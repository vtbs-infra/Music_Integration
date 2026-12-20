use crate::{link::public_dns, proxy::Pool};
use parking_lot::Mutex;
use std::{
    collections::VecDeque,
    io::{self, Read, Seek, SeekFrom},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use symphonia::core::io::MediaSource;
use url::Url;

const BLOCK: u64 = 128 * 1024;
const BLOCKS: usize = 128;
static HTTP: Pool = Pool::new(|| {
    ureq::AgentBuilder::new()
        .https_only(true)
        .redirects(0)
        .resolver(public_dns)
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(18))
});
pub fn reset() {
    HTTP.reset()
}
fn error() -> io::Error {
    io::Error::other("音频网络请求失败")
}

fn discard(mut input: impl Read, mut left: u64, cancel: &AtomicBool) -> io::Result<()> {
    let mut chunk = [0u8; 16384];
    while left > 0 {
        if cancel.load(Ordering::Acquire) {
            return Err(error());
        }
        let limit = left.min(chunk.len() as u64) as usize;
        let n = input.read(&mut chunk[..limit])?;
        if n == 0 {
            return Err(error());
        }
        left -= n as u64;
    }
    Ok(())
}
#[test]
fn stop_discarding_when_cancelled() {
    let cancel = AtomicBool::new(false);
    let mut data = io::Cursor::new(vec![0; 65536]);
    struct One<'a>(&'a mut io::Cursor<Vec<u8>>, &'a AtomicBool);
    impl Read for One<'_> {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            self.1.store(true, Ordering::Release);
            self.0.read(b)
        }
    }
    assert!(discard(One(&mut data, &cancel), 65536, &cancel).is_err());
    assert_eq!(data.position(), 16384);
    let off = AtomicBool::new(false);
    assert!(discard(&[1, 2][..], 3, &off).is_err());
    assert!(discard(&[1, 2][..], 2, &off).is_ok());
}
#[derive(Default)]
pub struct Cache {
    len: Option<u64>,
    blocks: VecDeque<(u64, Arc<[u8]>)>,
}
impl Cache {
    fn get(&mut self, at: u64) -> Option<Arc<[u8]>> {
        let i = self.blocks.iter().position(|b| b.0 == at)?;
        let block = self.blocks.remove(i)?;
        let value = Arc::clone(&block.1);
        self.blocks.push_front(block);
        Some(value)
    }
    fn insert(&mut self, at: u64, bytes: Arc<[u8]>) {
        if self.blocks.len() == BLOCKS {
            self.blocks.pop_back();
        }
        self.blocks.push_front((at, bytes));
    }
}
pub struct RangeReader {
    url: Url,
    position: u64,
    cache: Arc<Mutex<Cache>>,
    cancel: Arc<AtomicBool>,
    network: Option<(u64, u64, Box<dyn Read + Send + Sync>)>,
}
impl RangeReader {
    pub fn new(url: &str, cache: Arc<Mutex<Cache>>, cancel: Arc<AtomicBool>) -> io::Result<Self> {
        let mut reader = Self {
            url: Url::parse(url).map_err(|_| error())?,
            position: 0,
            cache,
            cancel,
            network: None,
        };
        if reader.byte_len().is_none() {
            reader.connect(0)?;
        }
        Ok(reader)
    }
    fn connect(&mut self, start: u64) -> io::Result<()> {
        let mut u = self.url.clone();
        for _ in 0..=3 {
            if self.cancel.load(Ordering::Acquire) {
                return Err(error());
            }
            if u.scheme() != "https"
                || u.port().is_some()
                || u.password().is_some()
                || !u.username().is_empty()
                || u.domain().is_none()
            {
                return Err(error());
            }
            let r = HTTP
                .client()
                .get(u.as_str())
                .set("Range", &format!("bytes={start}-"))
                .set("Accept-Encoding", "identity")
                .set("User-Agent", crate::net::BROWSER_UA)
                .call()
                .map_err(|_| error())?;
            if matches!(r.status(), 301 | 302 | 303 | 307 | 308) {
                u = u
                    .join(r.header("location").ok_or_else(error)?)
                    .map_err(|_| error())?;
                continue;
            }
            let parse = |v: &str| v.parse::<u64>().map_err(|_| error());
            let (mut from, end, len) = match r.status() {
                206 => {
                    let (range, total) = r
                        .header("content-range")
                        .and_then(|v| v.strip_prefix("bytes "))
                        .and_then(|v| v.split_once('/'))
                        .ok_or_else(error)?;
                    let (a, b) = range.split_once('-').ok_or_else(error)?;
                    if parse(a)? != start {
                        return Err(error());
                    }
                    (
                        start,
                        parse(b)?.checked_add(1).ok_or_else(error)?,
                        parse(total)?,
                    )
                }
                200 => {
                    let len = parse(r.header("content-length").ok_or_else(error)?)?;
                    (0, len, len)
                }
                _ => return Err(error()),
            };
            if end > len
                || end <= start
                || len > 4 * 1024 * 1024 * 1024
                || self.byte_len().is_some_and(|l| l != len)
            {
                return Err(error());
            }
            self.cache.lock().len = Some(len);
            let mut stream = r.into_reader();
            if from < start {
                discard(&mut stream, start - from, &self.cancel)?;
                from = start;
            }
            self.network = Some((from, end, stream));
            return Ok(());
        }
        Err(error())
    }
    fn block(&mut self, start: u64) -> io::Result<Arc<[u8]>> {
        if let Some(bytes) = self.cache.lock().get(start) {
            return Ok(bytes);
        }
        let size = self
            .byte_len()
            .ok_or_else(error)?
            .saturating_sub(start)
            .min(BLOCK) as usize;
        let mut data = vec![0; size];
        let mut used = 0;
        while used < size {
            if self.cancel.load(Ordering::Relaxed) {
                return Err(error());
            }
            let pos = start + used as u64;
            if self
                .network
                .as_ref()
                .is_none_or(|(p, end, _)| *p != pos || *p >= *end)
            {
                self.connect(pos)?
            }
            let (at, end, stream) = self.network.as_mut().ok_or_else(error)?;
            let n = ((*end - *at) as usize).min(size - used);
            stream
                .read_exact(&mut data[used..used + n])
                .map_err(|_| error())?;
            *at += n as u64;
            used += n;
        }
        let bytes = Arc::from(data);
        self.cache.lock().insert(start, Arc::clone(&bytes));
        Ok(bytes)
    }
}
impl Read for RangeReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || self.position >= self.byte_len().ok_or_else(error)? {
            return Ok(0);
        }
        let off = self.position % BLOCK;
        let data = self.block(self.position - off)?;
        let n = (&data[off as usize..]).read(buf)?;
        self.position += n as u64;
        Ok(n)
    }
}
impl Seek for RangeReader {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let n = match from {
            SeekFrom::Start(n) => n,
            SeekFrom::End(i) => self
                .byte_len()
                .and_then(|v| v.checked_add_signed(i))
                .ok_or_else(error)?,
            SeekFrom::Current(i) => self.position.checked_add_signed(i).ok_or_else(error)?,
        };
        self.position = n;
        Ok(n)
    }
}
impl MediaSource for RangeReader {
    fn byte_len(&self) -> Option<u64> {
        self.cache.lock().len
    }
    fn is_seekable(&self) -> bool {
        true
    }
}
#[test]
fn seek_and_memory_bound() {
    let cache = Arc::new(Mutex::new(Cache::default()));
    cache.lock().len = Some(BLOCK + 3);
    cache.lock().insert(0, vec![7; BLOCK as usize].into());
    cache.lock().insert(BLOCK, vec![1, 2, 3].into());
    let mut r = RangeReader::new(
        "https://example.org/song",
        cache.clone(),
        Arc::new(false.into()),
    )
    .unwrap();
    r.seek(SeekFrom::End(-4)).unwrap();
    let mut b = [0; 4];
    r.read_exact(&mut b).unwrap();
    assert_eq!(b, [7, 1, 2, 3]);
    assert!(r.seek(SeekFrom::Start(0)).is_ok() && r.seek(SeekFrom::Current(-1)).is_err());
    for i in 1..=200 {
        cache.lock().insert(i, vec![0].into())
    }
    assert_eq!(cache.lock().blocks.len(), 128);
}
