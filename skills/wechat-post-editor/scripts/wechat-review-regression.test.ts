import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFrontmatter, replaceMarkdownImagesWithPlaceholders } from './wechat-markdown.ts';
import { imageElements, restoreMarkdownImages } from './wechat-html-images.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('nested metadata cannot override article declarations', () => {
  assert.equal(parseFrontmatter('---\noriginal: false\nreference:\n  original: true\n---\nBody').frontmatter.original, 'false');
});
test('HTML sidecar source URL and mixed article inputs stop before connecting', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-meta-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  fs.writeFileSync(path.join(dir,'post.html'), '<title>Fixture</title><p>Body</p>');
  fs.writeFileSync(path.join(dir,'post.md'), '---\nsourceUrl: https://example.test\n---\nBody');
  for (const [extra, expected] of [[[], /source.url|阅读原文/i], [['--image','missing.png'], /--image/]] as const) {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname,'wechat-article.ts'), '--html','post.html','--cdp-port','0', ...extra], {cwd:dir,env:{...process.env,HOME:dir,XDG_CONFIG_HOME:dir},encoding:'utf8'});
    assert.equal(r.status,1); assert.match(r.stderr,expected);
  }
});

test('file chooser failure removes listener before the fallback runs', async () => {
  const { chooseUploadFile } = await import('./wechat-image-upload.ts');
  let handler: unknown;
  const events = {on: (_:string,h:unknown) => {handler=h;}, off: (_:string,h:unknown) => {assert.equal(h,handler);handler=undefined;}};
  await assert.rejects(chooseUploadFile(events, async () => {throw Error('click failed');}), /click failed/);
  assert.equal(handler, undefined);
});

test('only body image syntax is replaced outside code', () => {
  const example = ['`![inline](x.png)`', '~~~md', '![sample](y.png)', '~~~'].join('\n');
  const result = replaceMarkdownImagesWithPlaceholders(example + '\n![real](z.png)', 'P');
  assert.equal(result.markdown, example + '\nP1');
});

test('ordinary article author must match the requested value before saving', async () => {
  const { assertArticleHasContent } = await import('./wechat-article-safety.ts');
  const body = { text: 'Body', images: [], author: '' };
  assert.throws(() => assertArticleHasContent(body, 'Jeff.Liu'), /author/i);
  assert.doesNotThrow(() => assertArticleHasContent({ ...body, author: 'Jeff.Liu' }, 'Jeff.Liu'));
});

test('uniformly indented article metadata keeps its own declaration', () => {
  const content = '---\n# editorial note\n  title: Guide\n  original: false\n  reference:\n    original: true\n---\nBody';
  const parsed = parseFrontmatter(content);
  assert.equal(parsed.frontmatter.original, 'false');
  assert.equal(parsed.body, 'Body');
  assert.throws(() => parseFrontmatter('---\n  title: T\n original: false\n---\nBody'), /YAML/i);
});

test('API dry-run reads HTML metadata before account defaults and advertises file input', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-meta-api-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const config = path.join(dir,'.baoyu-skills','wechat-post-editor');
  fs.mkdirSync(config,{recursive:true});
  fs.writeFileSync(path.join(config,'EXTEND.md'),'default_author: Account\ndefault_publish_method: remote-api');
  fs.writeFileSync(path.join(dir,'album.html'), '<title>Album</title><meta name=author content="A &amp; B"><meta content="Article digest" name=description><body>Body</body>');
  function run(...args: string[]) {
    const result = spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),path.join(import.meta.dirname,'wechat-api.ts'),...args],
      {cwd:dir,env:{...process.env,HOME:dir,XDG_CONFIG_HOME:dir},encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  }
  const preview = JSON.parse(run('album.html','--dry-run'));
  assert.equal(preview.author,'A & B');
  assert.equal(preview.digest,'Article digest');
  assert.equal(preview.method, 'remote-api');
  assert.equal(JSON.parse(run('album.html', '--dry-run', '--direct')).method, 'api');
  const conflicting = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, 'wechat-api.ts'),
    'album.html', '--dry-run', '--direct', '--remote'], { cwd: dir, encoding: 'utf8' });
  assert.equal(conflicting.status, 1);
  assert.match(conflicting.stderr, /--direct.*--remote/);
  assert.equal(JSON.parse(run('album.html','--dry-run','--author','Override')).author,'Override');
  assert.match(run('--help'),/album\.html --type newspic/i);
});

test('gallery waits for an assigned ID before reloading exactly once', async () => {
  const {verifySavedGallery} = await import('./wechat-new-editor.ts');
  let reads = 0, reloads = 0;
  const read = async <T>(expr:string): Promise<T> => {
    if (expr.includes('performance.timeOrigin')) return {id: ++reads === 1 ? null : '42', clock:reloads+1} as T;
    if (expr.includes('hasUploadedImage')) return {uploaded:1,images:['one'],loading:false,failed:false} as T;
    return true as T;
  };
  await verifySavedGallery(read,async()=>{ reloads++; },['one'],'Title','Body',async()=>{});
  assert.equal(reloads,1);
  await assert.rejects(verifySavedGallery(async <T>() => ({id:null,clock:1}) as T,async()=>{reloads++;},['one'],'Title','Body',async()=>{}),/identity/);
  assert.equal(reloads,1);
});

test('frontmatter delimiters tolerate trailing whitespace and reject unclosed metadata', () => {
  assert.deepEqual({...parseFrontmatter('--- \r\noriginal: false\r\n---\t \r\nBody').frontmatter}, {original:'false'});
  assert.throws(() => parseFrontmatter('---\n# note\noriginal: false\nBody'), /unclosed|unterminated/i);
  for (const body of ['---\nBody','---\nBody\n---\nMore']) assert.equal(parseFrontmatter(body).body, body);
});

test('Markdown conversion preserves literal metadata and rich formatting in every theme', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-render-metadata-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'article.md'), [
    '---', 'title: "研发: 周报"', 'author: "示例 # 作者"', 'summary: |-',
    '  摘要第一行', '  摘要第二行', 'original: true', 'content_source: 个人观点，仅供参考', '---',
    '# 正文标题', '', '第一段与[参考链接](https://example.test/ref)。', '',
    '| 项目 | 进度 |', '| --- | --- |', '| 测试 | 通过 |',
  ].join('\n'));
  for (const theme of ['default', 'grace', 'simple', 'modern']) {
    const result = spawnSync('bun', [path.join(import.meta.dirname, 'md-to-wechat.ts'), 'article.md', '--theme', theme], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const article = JSON.parse(result.stdout);
    const html = fs.readFileSync(article.htmlPath, 'utf8');
    assert.equal(article.title, '研发: 周报');
    assert.equal(article.author, '示例 # 作者');
    assert.equal(article.summary, '摘要第一行 摘要第二行');
    assert.match(html, /<title>研发: 周报<\/title>/);
    assert.match(html, /<meta name="author" content="示例 # 作者"/);
    assert.match(html, /<meta name="description" content="摘要第一行\n摘要第二行"/);
    assert.match(html, /<table[\s>]/);
    assert.match(html, /https:\/\/example\.test\/ref/);
    assert.doesNotMatch(result.stderr, /Error parsing front-matter/);
  }
});

test('Markdown conversion preserves body text after a leading horizontal rule', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-render-rule-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'article.md'), '---\n\n第一段应当保留。\n\n---\n\n末段也应当保留。\n');
  const result = spawnSync('bun', [path.join(import.meta.dirname, 'md-to-wechat.ts'), 'article.md'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
  });
  assert.equal(result.status, 0, result.stderr);
  const html = fs.readFileSync(JSON.parse(result.stdout).htmlPath, 'utf8');
  const body = html.slice(html.indexOf('<body'));
  assert.match(body, /第一段应当保留。/);
  assert.match(body, /末段也应当保留。/);
});

test('an explicit article title also overrides the rendered HTML title', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-render-title-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configDir = path.join(dir, '.baoyu-skills', 'wechat-post-editor');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'EXTEND.md'), 'default_publish_method: api\n');
  const title = '审核: A & B';
  const inputs = [
    ['md-to-wechat.ts', '---\ntitle: 原标题\n---\n\n# 正文标题\n\n正文。\n'],
    ['wechat-api.ts', '# 正文标题\n\n正文。\n', '--dry-run', '--direct'],
  ];

  for (const [script, source, ...flags] of inputs) {
    fs.writeFileSync(path.join(dir, 'article.md'), source);
    const result = spawnSync('bun', [path.join(import.meta.dirname, script), 'article.md', '--title', title, ...flags], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const article = JSON.parse(result.stdout);
    const html = fs.readFileSync(article.htmlPath, 'utf8');
    assert.equal(article.title, title);
    assert.match(html, /<title>审核: A &amp; B<\/title>/, script);
    assert.match(html, /正文。/);
  }
});

test('Markdown entry points keep each named series on its own template', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-series-styles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, '.baoyu-skills', 'wechat-post-editor');
  fs.mkdirSync(path.join(config, 'styles'), { recursive: true });
  fs.writeFileSync(path.join(config, 'EXTEND.md'), 'default_publish_method: api\ndefault_theme: grace\n');
  fs.writeFileSync(path.join(config, 'styles', 'series-a.css'), 'h2 { color: #123947; text-align: left; }');
  fs.writeFileSync(path.join(config, 'styles', 'series-b.css'), 'h2 { color: #716491; text-align: right; }');
  fs.mkdirSync(path.join(dir, 'drafts'));
  const markdown = '# 主标题\n\n## 小标题\n\n正文。\n';
  const writeArticle = (series?: string) => fs.writeFileSync(path.join(dir, 'drafts', 'post.md'),
    (series ? '---\nseries: ' + series + '\n---\n' : '') + markdown);
  const run = (script: string, ...flags: string[]) => spawnSync('bun', [
    path.join(import.meta.dirname, script), 'drafts/post.md', ...flags,
  ], { cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir } });
  const htmlOf = (result: ReturnType<typeof run>) => {
    assert.equal(result.status, 0, result.stderr);
    return fs.readFileSync(JSON.parse(result.stdout).htmlPath, 'utf8');
  };

  writeArticle('series-a');
  const a = htmlOf(run('md-to-wechat.ts'));
  assert.match(a, /<h2[^>]+text-align:\s*left/);
  assert.match(a, /#123947/i);
  assert.doesNotMatch(a, /#716491/i);
  assert.equal(htmlOf(run('wechat-api.ts', '--dry-run')), a);

  writeArticle();
  const b = htmlOf(run('md-to-wechat.ts', '--series', 'series-b'));
  assert.match(b, /<h2[^>]+text-align:\s*right/);
  assert.match(b, /#716491/i);
  assert.doesNotMatch(b, /#123947/i);
  assert.equal(htmlOf(run('wechat-api.ts', '--dry-run', '--series', 'series-b')), b);
  const standard = htmlOf(run('md-to-wechat.ts'));
  assert.match(standard, /#92617E/i);
  assert.equal(htmlOf(run('wechat-api.ts', '--dry-run')), standard);
  assert.doesNotMatch(standard, /#123947|#716491/i);

  writeArticle('series-a');
  for (const [flags, error] of [
    [['--series', 'series-b'], /conflict/i],
    [['--theme', 'grace'], /series.*theme/i],
  ] as const) {
    const result = run('md-to-wechat.ts', ...flags);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
  }
  writeArticle('missing-series');
  const missing = run('wechat-api.ts', '--dry-run');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /unknown series.*missing-series/i);
});

test('series flags never silently fall back to the standalone theme', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-series-flags-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prefs = path.join(dir, '.baoyu-skills', 'wechat-post-editor');
  fs.mkdirSync(prefs, { recursive: true });
  fs.writeFileSync(path.join(prefs, 'EXTEND.md'), 'default_publish_method: api\n');
  const post = path.join(dir, 'post.md');
  fs.writeFileSync(post, '# 文章标题\n\n## 小标题\n\n正文。');
  const run = (script: string, ...flags: string[]) => spawnSync('bun', [path.join(import.meta.dirname, script), ...flags], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
  });

  for (const [script, ...flags] of [['md-to-wechat.ts'], ['wechat-api.ts', '--dry-run']]) {
    const output = run(script!, '--series=project-docs', 'post.md', ...flags);
    assert.equal(output.status, 0, output.stderr);
    assert.equal(JSON.parse(output.stdout).series, 'project-docs', script);
  }

  for (const [args, message] of [
    [['--seres', 'project-docs', 'post.md'], /Unknown option: --seres/],
    [['post.md', '--series'], /--series requires a value/],
    [['--series=', 'post.md'], /--series requires a value/],
    [['post.md', 'post.md'], /one Markdown input/i],
  ] as const) {
    const rejected = run('md-to-wechat.ts', ...args);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, message);
    assert.equal(rejected.stdout, '');
  }

  fs.writeFileSync(post, '---\nseries: project-docs\n---\n\n# 文章标题\n\n正文。');
  const browser = run('wechat-article.ts', '--markdown', 'post.md', '--series=converge', '--cdp-port', '1');
  assert.notEqual(browser.status, 0);
  assert.match(browser.stderr, /Conflicting series in --series and Markdown frontmatter/);
});

test('the built-in comparison and practical guide templates keep their distinct visual rules', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-built-in-series-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'post.md'), [
    '# 文章标题', '', '## 小标题', '', '正文与[引用](https://example.test/ref)。',
    '', '| 表头 |', '| --- |', '| 内容 |',
    '', '<figure><img src="https://example.test/chart.png"><figcaption>例图说明</figcaption></figure>',
  ].join('\n'));
  for (const [series, accent, other] of [
    ['product-comparison', '#123947', '#0f4c81'],
    ['ai-practical-guide', '#0f4c81', '#123947'],
  ]) {
    const result = spawnSync('bun', [path.join(import.meta.dirname, 'md-to-wechat.ts'), 'post.md', '--series', series!], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const article = JSON.parse(result.stdout);
    const html = fs.readFileSync(article.htmlPath, 'utf8');
    assert.equal(article.series, series);
    const heading = html.match(/<h2[^>]*>/i)?.[0] ?? '';
    assert.ok(heading.includes(accent!), heading);
    assert.ok(!heading.includes(other!), heading);
    assert.match(heading, /text-align:\s*left/);
    assert.match(html, /<table[^>]+table-layout:\s*fixed/);
    assert.match(html, /<figcaption[^>]+font-size:\s*1[23]px/);
    assert.match(html, /<i[^>]+display:\s*block[^>]*>https:\/\/example\.test\/ref/);
  }
});

test('Project Docs and Converge keep distinct heading, callout and command styles', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-skill-series-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prefs = path.join(dir, '.baoyu-skills', 'wechat-post-editor');
  fs.mkdirSync(prefs, { recursive: true });
  fs.writeFileSync(path.join(prefs, 'EXTEND.md'), 'default_publish_method: api\ndefault_theme: grace\n');
  const content = [
    '# Skill 更新', '', '> 版本提示。', '', '## 安装与使用', '', '正文段落。',
    '', '~~~sh', 'curl -fsSL https://example.test/install.sh --output skill-install.sh', '~~~',
  ].join('\n');
  const render = (series: string, cli: string, ...flags: string[]) => {
    fs.writeFileSync(path.join(dir, 'post.md'), '---\nseries: ' + series + '\n---\n' + content);
    const result = spawnSync('bun', [path.join(import.meta.dirname, cli), 'post.md', ...flags], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.series, series);
    return fs.readFileSync(output.htmlPath, 'utf8');
  };

  const docs = render('project-docs', 'md-to-wechat.ts');
  assert.equal(render('project-docs', 'wechat-api.ts', '--dry-run'), docs);
  assert.match(docs, /<h2[^>]+border-left:\s*4px solid #0d9488/);
  assert.match(docs, /<h2[^>]+text-align:\s*left/);
  assert.match(docs, /<p[^>]+font-size:\s*17px[^>]*>正文段落/);
  assert.match(docs, /<blockquote[^>]+background-color:\s*#f0fdfa/);
  assert.match(docs, /<pre[^>]+background-color:\s*#f1f5f9/);
  assert.match(docs, /<span class="mac-sign"[^>]+display:\s*none/);
  assert.doesNotMatch(docs, /#92617E/i);

  const converge = render('converge', 'md-to-wechat.ts');
  assert.equal(render('converge', 'wechat-api.ts', '--dry-run'), converge);
  assert.match(converge, /<h2[^>]+background-color:\s*#0f4c81/);
  assert.match(converge, /<h2[^>]+text-align:\s*center/);
  assert.match(converge, /<pre[^>]+white-space:\s*pre-wrap/);
  assert.match(converge, /<span class="mac-sign"[^>]+display:\s*flex/);
  assert.match(converge, /https:\/\/example\.test\/install\.sh/);
  assert.doesNotMatch(converge, /#0d9488|#f0fdfa|#92617E/i);
});

test('a series draft preserves its first chapter and removes only a duplicate leading title', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-series-headings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [start, first, duplicated] of [
    ['## 第一章\n\n', '第一章', false],
    ['# 发布说明\n\n## 第一章\n\n', '第一章', true],
    ['引言。\n\n## 第一章\n\n', '第一章', false],
  ] as const) {
    fs.writeFileSync(path.join(dir, 'post.md'), '---\ntitle: 发布说明\nseries: project-docs\n---\n\n' + start + '段落。\n\n## 第二章\n\n正文。');
    const result = spawnSync('bun', [path.join(import.meta.dirname, 'md-to-wechat.ts'), 'post.md'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const html = fs.readFileSync(JSON.parse(result.stdout).htmlPath, 'utf8');
    assert.match(html, /<title>发布说明<\/title>/);
    assert.deepEqual([...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(match => match[1]), [first, '第二章']);
    if (duplicated) assert.doesNotMatch(html, /<h1[^>]*>发布说明<\/h1>/);
  }
});

test('restoring Markdown images preserves the named series styles and alternative text', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-series-image-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'chart.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvosAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(dir, 'post.md'), '# 发布说明\n\n![版本图 "示例"](chart.png)\n\n正文。');
  const run = (series: string) => {
    const result = spawnSync('bun', [path.join(import.meta.dirname, 'md-to-wechat.ts'), 'post.md', '--series', series], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const receipt = JSON.parse(result.stdout);
    const html = fs.readFileSync(receipt.htmlPath, 'utf8');
    assert.match(html, />WECHATIMGPH_1<\/p>/);
    const [image] = imageElements(restoreMarkdownImages(html, receipt.contentImages));
    assert.ok(image, 'The renderer did not restore the image');
    const attrs = Object.fromEntries(image.attrs.map(({ name, value }) => [name, value]));
    assert.equal(attrs.alt, '版本图 "示例"');
    return attrs.style ?? '';
  };
  assert.match(run('project-docs'), /border:\s*1px solid #e2e8f0/);
  assert.match(run('project-docs'), /border-radius:\s*8px/);
  assert.doesNotMatch(run('converge'), /border-radius|#e2e8f0/);
});

test('same HTML draft produces matching browser, API preview and submitted metadata', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-route-comparison-'));
  const cwd = process.cwd();
  process.chdir(dir);
  t.after(() => { process.chdir(cwd); fs.rmSync(dir,{recursive:true,force:true}); });
  fs.mkdirSync('.baoyu-skills/wechat-post-editor',{recursive:true});
  fs.writeFileSync('.baoyu-skills/wechat-post-editor/EXTEND.md','accounts:\n  - name: Fixture\n    alias: fixture\n    app_id: mock\n    app_secret: mock');
  fs.writeFileSync('post.html','<html><head><title>HTML title</title><meta name="author" content="HTML author"><meta name="description" content="HTML digest"></head><p>Body</p></html>');
  fs.writeFileSync('post.md','---\n  title: Companion\n  summary: Companion digest\n  author: Companion author\n---\n# Other');
  const run = (script:string, args:string[]) => spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),path.join(import.meta.dirname,script),...args],{encoding:'utf8',env:{...process.env,HOME:dir,XDG_CONFIG_HOME:dir}});
  const browser = run('wechat-article.ts',['--html','post.html','--cdp-port','0']);
  assert.match(browser.stderr,/CDP port/);
  const preview = JSON.parse(run('wechat-api.ts',['post.html','--dry-run']).stdout);
  for (const [label, key] of [['Title','title'],['Author','author'],['Summary','digest']]) {
    assert.equal(browser.stdout.split('[wechat] '+label+': ')[1]?.split('\n')[0], preview[key]);
  }
  assert.equal(preview.title,'HTML title');
  const requests:string[] = [];
  let saved:any;
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit={}) => {
    const endpoint = new URL(url).pathname;
    requests.push(endpoint);
    if (endpoint.endsWith('/token')) return Response.json({access_token:'mock'});
    if (endpoint.endsWith('/add_material')) return Response.json({media_id:'cover'});
    if (endpoint.endsWith('/draft/get')) return Response.json({news_item:[saved]});
    assert.equal(endpoint,'/cgi-bin/draft/add');
    saved = JSON.parse(String(init.body)).articles[0];
    return Response.json({media_id:'draft'});
  });
  const {runWechatApi} = await import('./wechat-api.ts');
  fs.writeFileSync('cover.png',Buffer.from('89504e470d0a1a0a','hex'));
  await runWechatApi(['post.html','--cover','cover.png']);
  for (const key of ['title','author','digest']) assert.equal(saved[key],preview[key]);
  assert.equal(saved.content,'<p>Body</p>');
  requests.length = 0;
  for (const args of [[],['--summary','Explicit'],['--source-url','https://example.test']]) {
    await assert.rejects(runWechatApi(['post.html','--type','newspic',...args]), /newspic.*(summary|digest|source)/i);
  }
  assert.equal(requests.length,0);
  const gallery = run('wechat-browser.ts',['--markdown','post.md','--image','absent.png']);
  assert.match(gallery.stdout,/title="Companion"/);
});

test('gallery preview omits automatic summary and rejects each unsupported explicit field', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-gallery-preview-'));
  const cwd = process.cwd();
  process.chdir(dir);
  t.after(() => { process.chdir(cwd); fs.rmSync(dir,{recursive:true,force:true}); });
  const {runWechatApi, publishToDraft} = await import('./wechat-api.ts');
  fs.mkdirSync('.baoyu-skills/wechat-post-editor',{recursive:true});
  fs.writeFileSync('.baoyu-skills/wechat-post-editor/EXTEND.md','default_author: Fixture');
  fs.writeFileSync('album.html','<p>A sufficiently long paragraph for an automatic digest.</p>');
  const output: string[] = [];
  t.mock.method(console,'log',(value:string) => output.push(value));
  t.mock.method(globalThis,'fetch',async () => assert.fail('Unexpected HTTP request'));
  const args = ['album.html','--type','newspic'];
  await runWechatApi([...args,'--dry-run','--title','Fixture']);
  assert.equal('digest' in JSON.parse(output[0]!), false);
  for (const [flag,value] of [['--summary','Explicit'],['--source-url','https://example.test/']]) {
    for (const mode of [[],['--dry-run']]) {
      await assert.rejects(runWechatApi([...args,flag,value,...mode]), /newspic/);
    }
  }
  await assert.rejects(publishToDraft({articleType:'newspic',title:'T',digest:'Explicit',content:'Body',thumbMediaId:'',imageMediaIds:['one']},'mock'), /newspic/);
});

test('image paths use Markdown destinations and reference definitions', () => {
  const md = '![caption](a.png "title")\n![paren](a(b).png)\n![ref][id]\n\\![literal](unused.png)\n![[wiki.png|Wiki]]\n\n[id]: ref.png';
  const result = replaceMarkdownImagesWithPlaceholders(md,'P');
  assert.deepEqual(result.images.map(x=>x.originalPath),['a.png','a(b).png','ref.png','wiki.png']);
  assert.match(result.markdown,/literal/);
});
test('API detects truncated body even when all article links survive', async () => {
  const {publishToDraft} = await import('./wechat-api.ts');
  const link = '<a href="https://mp.weixin.qq.com/s/old">Earlier</a>';
  await assert.rejects(publishToDraft({title:'T',articleType:'news',content:'<p>Body</p>'+link,thumbMediaId:'cover'},'mock',async url=>({
    status:200,json:async()=>url.includes('/add?')?{media_id:'created-id'}:{news_item:[{title:'T',content:link,thumb_media_id:'cover',need_open_comment:1,only_fans_can_comment:0}]}
  }) as any),/created-id/);
});

test('gallery cover is refused in preview before any uploads', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gallery-cover-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'album.html'),'<title>Fixture</title><p>Body</p>');
  const r=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),path.join(import.meta.dirname,'wechat-api.ts'),'album.html','--type','newspic','--cover','extra.png','--dry-run'],{cwd:dir,env:{...process.env,HOME:dir,XDG_CONFIG_HOME:dir},encoding:'utf8'});
  assert.equal(r.status,1); assert.match(r.stderr,/newspic.*cover/i);
});

test('child renderer runs with only Bun and no npx on PATH', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wx-bun-only-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const installed = spawnSync('bun',['-e','console.log(process.execPath)'],{encoding:'utf8'});
  assert.equal(installed.status,0);
  fs.symlinkSync(installed.stdout.trim(),path.join(dir,'bun'));
  fs.writeFileSync(path.join(dir,'post.md'),'# Fixture\n\nBody');
  const r=spawnSync(path.join(dir,'bun'),[path.join(import.meta.dirname,'wechat-api.ts'),'post.md','--dry-run'],{
    cwd:dir,env:{...process.env,PATH:dir,HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir},encoding:'utf8'});
  assert.equal(r.status,0,r.stderr); assert.equal(JSON.parse(r.stdout).title,'Fixture');
});

test('missing ssh rejects through the caller without an unhandled child event',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wx-no-ssh-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const moduleUrl = new URL('./wechat-remote-publish.ts',import.meta.url).href;
  const script = 'import {startSshTunnel,normalizeRemoteConfig} from '+JSON.stringify(moduleUrl)+'; try {await startSshTunnel(normalizeRemoteConfig({host:"fixture.invalid"}));process.exitCode=2;}catch(e){console.log(e.message)}';
  const r=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),'--input-type=module','-e',script],{cwd:dir,env:{...process.env,PATH:dir},encoding:'utf8',timeout:3000});
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/ssh/i);
});

test('gallery publisher rejects a separate cover before contacting the API', async () => {
  const { publishToDraft } = await import('./wechat-api.ts');
  let requests = 0;
  await assert.rejects(publishToDraft({
    title: 'Album', articleType: 'newspic', content: 'Body',
    thumbMediaId: 'separate-cover', imageMediaIds: ['first'],
  }, 'mock', async () => { requests++; throw new Error('Unexpected request'); }), /cover/i);
  assert.equal(requests, 0);
});

test('gallery verification checks photo order, settings and text with one write per attempt', async () => {
  const { publishToDraft } = await import('./wechat-api.ts');
  for (const mismatch of ['none', 'order', 'comment', 'body', 'author']) {
    const endpoints: string[] = [];
    const result = publishToDraft({
      title: 'Album', articleType: 'newspic', content: '<p>Body</p>',
      thumbMediaId: '', author: 'Fixture', imageMediaIds: ['first', 'second'],
    }, 'mock', async url => {
      const endpoint = new URL(url).pathname;
      endpoints.push(endpoint);
      if (endpoint.endsWith('/add')) return Response.json({ media_id: 'created' });
      const ids = mismatch === 'order' ? ['second', 'first'] : ['first', 'second'];
      return Response.json({ news_item: [{
        title: 'Album', article_type: 'newspic', content: mismatch === 'body' ? '' : 'Body',
        author: mismatch === 'author' ? 'Other' : 'Fixture', need_open_comment: mismatch === 'comment' ? 0 : 1,
        only_fans_can_comment: 0, image_info: { image_list: ids.map(image_media_id => ({ image_media_id })) },
      }] });
    });
    if (mismatch === 'none') assert.equal((await result).media_id, 'created');
    else await assert.rejects(result, /Draft created was created/);
    assert.deepEqual(endpoints, ['/cgi-bin/draft/add', '/cgi-bin/draft/get']);
  }
});

test('gallery upload sends reader-facing text with decoded entities and paragraph boundaries', async () => {
  const {publishToDraft} = await import('./wechat-api.ts');
  let saved;
  const content = '<style>.draft{color:red}</style><p>Read <span title="a > b">this</span> &copy;</p><div>Next<br>line</div>';
  await publishToDraft({articleType:'newspic', title:'Fixture', thumbMediaId:'', imageMediaIds:['one'], content}, 'mock', async (url, init) => {
    if (url.includes('/add?')) {
      saved = JSON.parse(String(init?.body)).articles[0];
      assert.equal(saved.content, 'Read this ©\nNext\nline');
      return Response.json({media_id:'fixture'});
    }
    return Response.json({news_item:[saved]});
  });
});

test('new drafts reject malformed read-more URLs from CLI and metadata before requests', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-read-more-'));
  const previous = process.cwd();
  process.chdir(root);
  t.after(() => { process.chdir(previous); fs.rmSync(root,{recursive:true,force:true}); });
  fs.mkdirSync('.baoyu-skills/wechat-post-editor', {recursive:true});
  fs.writeFileSync('.baoyu-skills/wechat-post-editor/EXTEND.md','default_author: Fixture');
  fs.writeFileSync('post.html','<title>Fixture</title><p>Body</p>');
  const {runWechatApi} = await import('./wechat-api.ts');
  t.mock.method(globalThis,'fetch',async () => assert.fail('Unexpected HTTP'));
  for (const input of ['cli','html companion','markdown']) {
    const args = input === 'cli' ? ['post.html','--source-url','invalid'] : [input === 'markdown' ? 'post.md' : 'post.html'];
    if (input !== 'cli') fs.writeFileSync('post.md','---\nsourceUrl: invalid\n---\n# Fixture\nBody');
    for (const mode of [[],['--dry-run']]) await assert.rejects(runWechatApi([...args,...mode]), /source-url/i);
  }
});

test('structured read-more metadata cannot silently disappear during parsing', () => {
  for (const name of ['sourceUrl','contentSourceUrl','content_source_url']) {
    assert.throws(() => parseFrontmatter('---\n'+name+': [one, two]\n---\nBody'), /source.url|sourceurl/i);
  }
});

test('remote upload asset download has a deadline that covers the response body', async t => {
  const {loadUploadAsset} = await import('./wechat-image-loader.ts');
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    assert.ok(init?.signal instanceof AbortSignal);
    return new Response(new Uint8Array([1]));
  });
  assert.equal((await loadUploadAsset('https://images.example.test/photo.png')).fileSize,1);
});

test('both browser galleries reject ten explicit images before file or desktop access', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'wx-gallery-limit-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  for (const name of ['wechat-browser.ts','wechat-agent-browser.ts']) {
    const args = ['--title','Fixture','--content','Body',...Array.from({length:10},(_,i)=>['--image','absent-'+i+'.png']).flat()];
    const result = spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),path.join(import.meta.dirname,name),...args],{cwd:root,env:{...process.env,HOME:root,XDG_CONFIG_HOME:root},encoding:'utf8'});
    assert.equal(result.status,1); assert.match(result.stderr,/9 images/);
  }
});

test('Mermaid render failures stop Markdown preparation before a draft can lose a diagram', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'wx-mermaid-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const input = path.join(root,'post.md');
  fs.writeFileSync(input,'# Diagram\n\n```mermaid\ngraph TD\nA --> B\n```\n');
  for (const name of ['md-to-wechat.ts','wechat-markdown.ts','wechat-yaml.ts','wechat-ego-artifacts.ts','wechat-html-images.ts','wechat-image-processor.ts','wechat-series-style.ts','wechat-extend-config.ts','wechat-declarations.ts']) {
    fs.copyFileSync(path.join(import.meta.dirname,name),path.join(root,name));
  }
  const modules = path.join(root,'node_modules');
  const renderer = path.join(modules,'baoyu-chrome-cdp');
  fs.mkdirSync(renderer,{recursive:true});
  for (const name of ['baoyu-md','remark-parse','unified','js-yaml','parse5','jimp','@jsquash']) {
    fs.symlinkSync(path.join(import.meta.dirname,'node_modules',name), path.join(modules,name));
  }
  fs.writeFileSync(path.join(renderer,'package.json'),JSON.stringify({type:'module',exports:{'./mermaid':'./mock.js'}}));
  fs.writeFileSync(path.join(renderer,'mock.js'),`import {writeFileSync} from 'node:fs';
    writeFileSync(process.env.FIXTURE_MARKER, 'loaded');
    export async function closeRenderer() {}
    export async function renderMermaidToPng(_code, output) {
      if (process.env.FIXTURE_RENDER === 'failure') throw Error('fixture render failure');
      writeFileSync(output, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvosAAAAASUVORK5CYII=', 'base64'));
    }`);
  const marker = path.join(root, 'renderer-loaded');
  const run = (mode: string, ...flags: string[]) => spawnSync('bun', [path.join(root, 'md-to-wechat.ts'), input, ...flags], {
    cwd: root, encoding: 'utf8', env: { ...process.env, FIXTURE_MARKER: marker, FIXTURE_RENDER: mode, TMPDIR: root },
  });
  const blocked = run('success');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Mermaid.*--ego-space/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(blocked.stdout.trim(), '');

  for (const mode of ['failure','success']) {
    const result = run(mode, '--render-mermaid-with-chrome');
    assert.equal(result.status,mode === 'failure' ? 1 : 0,result.stderr);
    if (mode === 'success') assert.equal(JSON.parse(result.stdout).contentImages.length,1);
    else { assert.match(result.stderr,/fixture render failure/); assert.equal(result.stdout.trim(),''); }
  }
  fs.unlinkSync(marker);
  const cached = run('failure');
  assert.equal(cached.status, 0, cached.stderr);
  assert.equal(JSON.parse(cached.stdout).contentImages.length, 1);
  assert.equal(fs.existsSync(marker), false);
});
