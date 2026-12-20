// Import the Apache-2.0 provider modules, without the RustMusic desktop shell.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
const repo = '.reference/RustMusic'
const pin = '94627ec362cae1f1912e72ccf9a597fad02f9da4'
if (execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== pin)
  throw Error('Incorrect RustMusic revision')
const root = 'vendor/rustmusic'
mkdirSync(root, { recursive: true })
copyFileSync(repo + '/LICENSE', root + '/LICENSE')
const modules = {
  netease: 'crypto login models playlists search url mod',
  qq: 'browse login playlists search url mod',
  kugou: 'browse device search url user mod',
  '': 'models net',
}
for (const [name, files] of Object.entries(modules)) {
  mkdirSync(root + '/' + name, { recursive: true })
  for (const base of files.split(' ')) {
    const filename = (name ? name + '/' : '') + base + '.rs'
    let code = readFileSync(repo + '/src-tauri/src/' + filename, 'utf8').replaceAll('\r\n', '\n')
    const changes = []
    function change(reason, pattern, replacement = '') {
      const before = code
      code = code.replace(pattern, replacement)
      if (before !== code) changes.push(reason)
    }
    change('omitted upstream tests', /^#\[cfg\(test\)\][\s\S]*$/m)
    if (base === 'mod') {
      change('omitted lyrics', /^(?:mod lyrics?;|pub use lyrics?::.*;)\n/gm)
      if (name === 'netease') {
        change('omitted discovery', /mod browse;\n|pub use browse::\{[^}]*\};\n/g)
        change(
          'playlist editing extension',
          /mod playlists;/,
          'mod playlists;\n#[path = "../../../src/edits.rs"] pub mod edits;',
        )
        change('unused attributes', /(\#\[allow\(unused_imports\)\]\n)+/g, '')
      }
    }
    if (filename === 'net.rs')
      change('omitted updater and proxy discovery', /\/\/ ---------- 跨平台系统代理[\s\S]*/)
    if (filename === 'models.rs')
      change(
        'kept online search and playlist models',
        /(\n\n)[\s\S]*?(?=#\[derive[^\n]*\n#\[serde[^\n]*\npub struct UserPlaylistMeta)/,
        '\n',
      )
    if (filename === 'netease/playlists.rs') {
      change(
        'reject incomplete track details',
        /    if out.len\(\) < ids\.len\(\) \{[\s\S]*?\n    \}/,
        '    if out.len()!=expected { return Err("歌曲详情不完整，暂不覆盖原快照".into()); }',
      )
      change(
        'do not log remote responses',
        /Err\(e\) => \{\s*eprintln!\("\[netease\].*?;\s*continue;/,
        'Err(_) => {\n                continue;',
      )
      change(
        'return playlist ownership and kind',
        /                    track_count: count,/,
        '                    track_count: count,\n                    owned: p["userId"].as_i64() == Some(uid),\n                    favorites: p["specialType"].as_i64() == Some(5),',
      )
      change(
        'validate complete data before replacing local snapshots',
        /    let parse_song =/,
        '    let expected = v["playlist"]["trackCount"].as_u64().ok_or("缺少歌单总数，已保留原快照")? as usize;\n    let parse_song =',
      )
      change(
        'guard missing IDs',
        /    if ids.is_empty\(\) \{\n        \/\/ 无 trackIds/,
        '    if (ids.is_empty() && by_id.len()!=expected) || (!ids.is_empty() && ids.len()!=expected) { return Err("云端歌单未完整返回，已保留原快照".into()); }\n    if ids.is_empty() {\n        // 无 trackIds',
      )
    }
    if (filename === 'models.rs')
      change(
        'playlist flags',
        /    pub track_count: i64,/,
        '    pub track_count: i64,\n    pub owned: bool,\n    pub favorites: bool,',
      )
    if (filename === 'qq/playlists.rs')
      change(
        'playlist flags',
        /out.push\(crate::models::UserPlaylistMeta \{/,
        'out.push(crate::models::UserPlaylistMeta {\n            owned: false, favorites: false,',
      )
    if (filename === 'netease/url.rs')
      change(
        'reject preview streams',
        /        if let Some\(u\) = url \{/,
        '        if let Some(u) = url {\n            if !first["freeTrialInfo"].is_null() {return Err("仅返回试听片段，请核对会员权益".into());}',
      )
    writeFileSync(
      root + '/' + filename,
      (changes.length ? '// Soundweave changes: ' + changes.join(', ') + '.\n' : '') + code,
    )
  }
}
