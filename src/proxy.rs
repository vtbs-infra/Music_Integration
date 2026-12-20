//! Shared routing for platform APIs, share links and native audio.
use parking_lot::RwLock;
use regex::RegexSet;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use ureq::{Agent, AgentBuilder, Request};
use url::Url;

static SYSTEM: AtomicBool = AtomicBool::new(false);

pub fn use_system(enabled: bool) {
    SYSTEM.store(enabled, Ordering::Release);
    crate::net::rebuild_shared_agent();
    crate::link::reset();
    crate::audio::stream::reset();
    crate::qq::rebuild_agents();
}

fn endpoint(servers: &str, scheme: &str) -> Option<String> {
    let mut generic = None;
    let mut http = None;
    let mut https = None;
    for entry in servers.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        match entry.split_once('=') {
            Some((kind, value)) if !value.trim().is_empty() => {
                match kind.trim().to_ascii_lowercase().as_str() {
                    "http" => http = Some(value.trim()),
                    "https" => https = Some(value.trim()),
                    _ => (),
                }
            }
            None => generic = Some(entry),
            _ => (),
        }
    }
    match scheme {
        "https" => https.or(http).or(generic),
        "http" => http.or(generic),
        _ => None,
    }
    .map(str::to_owned)
}

#[derive(Default)]
struct Bypass {
    local: bool,
    hosts: Option<RegexSet>,
}
impl Bypass {
    fn parse(raw: &str) -> Self {
        let mut local = false;
        let mut patterns = Vec::new();
        for entry in raw.split(';').map(str::trim).filter(|s| !s.is_empty()) {
            if entry.eq_ignore_ascii_case("<local>") {
                local = true;
                continue;
            }
            let pattern = regex::escape(entry.trim_end_matches('/'))
                .replace(r"\*", ".*")
                .replace(r"\?", ".");
            patterns.push(format!("(?i)^{pattern}$"));
        }
        Self {
            local,
            hosts: RegexSet::new(patterns).ok(),
        }
    }
    fn matches(&self, url: &Url) -> bool {
        let Some(host) = url.host_str() else {
            return true;
        };
        let host = host.trim_end_matches('.');
        if self.local && !host.contains(['.', ':']) {
            return true;
        }
        let Some(patterns) = &self.hosts else {
            return false;
        };
        if patterns.is_empty() {
            return false;
        }
        let origin = format!("{}://{host}", url.scheme());
        if patterns.is_match(host) || patterns.is_match(&origin) {
            return true;
        }
        url.port_or_known_default().is_some_and(|port| {
            patterns.is_match(&format!("{host}:{port}"))
                || patterns.is_match(&format!("{origin}:{port}"))
        })
    }
}

fn windows_settings(system: bool) -> Option<(String, Bypass)> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    if !system {
        return None;
    }
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()?;
    if key.get_value::<u32, _>("ProxyEnable").ok()? == 0 {
        return None;
    }
    let servers = key.get_value::<String, _>("ProxyServer").ok()?;
    let bypass = key
        .get_value::<String, _>("ProxyOverride")
        .unwrap_or_default();
    Some((servers, Bypass::parse(&bypass)))
}

pub struct Client {
    direct: Agent,
    http: Option<Agent>,
    https: Option<Agent>,
    bypass: Bypass,
}
impl Client {
    pub(crate) fn new(build: fn() -> AgentBuilder) -> Self {
        Self::for_policy(build, None)
    }
    // Updates may override the music policy without reconfiguring any shared pool.
    pub(crate) fn for_policy(build: fn() -> AgentBuilder, system: Option<bool>) -> Self {
        let (servers, bypass) =
            windows_settings(system.unwrap_or_else(|| SYSTEM.load(Ordering::Acquire)))
                .unwrap_or_default();
        Self::with_settings(build, &servers, bypass)
    }
    fn with_settings(build: fn() -> AgentBuilder, servers: &str, bypass: Bypass) -> Self {
        // Explicit direct mode and Windows bypass rules must also ignore HTTP(S)_PROXY.
        let builder = || build().try_proxy_from_env(false);
        let proxied = |scheme| {
            let target = endpoint(servers, scheme)?;
            let proxy = ureq::Proxy::new(target).ok()?;
            // The resolver here connects to the user's proxy, which may be on loopback.
            Some(
                builder()
                    .resolver(|host: &str| {
                        use std::net::ToSocketAddrs;
                        host.to_socket_addrs().map(|it| it.collect())
                    })
                    .proxy(proxy)
                    .build(),
            )
        };
        Self {
            direct: builder().build(),
            http: proxied("http"),
            https: proxied("https"),
            bypass,
        }
    }
    fn route(&self, raw: &str) -> &Agent {
        if self.http.is_none() && self.https.is_none() {
            return &self.direct;
        }
        let Ok(url) = Url::parse(raw) else {
            return &self.direct;
        };
        if self.bypass.matches(&url) {
            return &self.direct;
        }
        match url.scheme() {
            "https" => self.https.as_ref(),
            "http" => self.http.as_ref(),
            _ => None,
        }
        .unwrap_or(&self.direct)
    }
    pub fn get(&self, url: &str) -> Request {
        self.route(url).get(url)
    }
    pub fn post(&self, url: &str) -> Request {
        self.route(url).post(url)
    }
}

// Swap complete pools on a policy change, leaving requests already in flight alone.
pub struct Pool {
    cache: RwLock<Option<Arc<Client>>>,
    builder: fn() -> AgentBuilder,
}
impl Pool {
    pub const fn new(builder: fn() -> AgentBuilder) -> Self {
        Self {
            cache: RwLock::new(None),
            builder,
        }
    }
    pub fn client(&self) -> Arc<Client> {
        if let Some(client) = self.cache.read().as_ref() {
            return Arc::clone(client);
        }
        self.cache
            .write()
            .get_or_insert_with(|| Arc::new(Client::new(self.builder)))
            .clone()
    }
    pub fn reset(&self) {
        *self.cache.write() = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proxy_endpoints_and_http_fallback() {
        let servers = "http=proxy:123; HTTPS = secure:456 ;ftp=other";
        assert_eq!(endpoint(servers, "https").as_deref(), Some("secure:456"));
        assert_eq!(endpoint(servers, "http").as_deref(), Some("proxy:123"));
        assert_eq!(
            endpoint("http=127.0.0.1:7890", "https").as_deref(),
            Some("127.0.0.1:7890")
        );
        assert_eq!(
            endpoint("proxy:3128", "https").as_deref(),
            Some("proxy:3128")
        );
        assert_eq!(endpoint("ftp=other", "https"), None);
    }
    #[test]
    fn bypass_is_matched_against_the_destination_not_the_path() {
        let b = Bypass::parse(
            "<local>; *.QQ.com ;music.163.com;127.*;gateway.kugou.com:443;https://media.example;[::1]",
        );
        for url in [
            "https://u.y.qq.com/a",
            "https://music.163.com",
            "https://intranet/a",
            "http://127.0.0.1",
            "https://gateway.kugou.com",
            "https://media.example",
            "http://[::1]",
        ] {
            assert!(b.matches(&Url::parse(url).unwrap()), "{url}");
        }
        for url in [
            "https://music.163.com.example/a",
            "https://www.example.net/qq.com",
            "https://gateway.kugou.com:444",
            "http://media.example",
            "https://notqq.com/",
        ] {
            assert!(!b.matches(&Url::parse(url).unwrap()), "{url}");
        }
    }
    #[test]
    fn routing_uses_http_fallback_except_for_bypassed_destinations() {
        let client = Client::with_settings(
            AgentBuilder::new,
            "http=127.0.0.1:7890",
            Bypass::parse("*.music.163.com;*.qq.com;*.kugou.com"),
        );
        for url in [
            "https://interface.music.163.com/",
            "https://u.y.qq.com/",
            "http://mobiles.kugou.com/",
        ] {
            assert!(std::ptr::eq(client.route(url), &client.direct));
        }
        assert!(std::ptr::eq(
            client.route("https://example.org/"),
            client.https.as_ref().unwrap()
        ));
        assert!(std::ptr::eq(
            client.route("http://example.org/"),
            client.http.as_ref().unwrap()
        ));
        let off = Client::with_settings(AgentBuilder::new, "", Bypass::default());
        assert!(std::ptr::eq(off.route("https://example.org/"), &off.direct));
    }

    #[test]
    fn a_new_pool_does_not_reuse_connections_after_a_reset() {
        let pool = Pool::new(AgentBuilder::new);
        let previous = pool.client();
        assert!(Arc::ptr_eq(&previous, &pool.client()));
        pool.reset();
        assert!(!Arc::ptr_eq(&previous, &pool.client()));
    }
}
