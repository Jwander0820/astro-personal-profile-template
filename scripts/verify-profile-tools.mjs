import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs, { cp, mkdir, mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer as createTcpServer } from 'node:net';
import { EventEmitter } from 'node:events';
import {
  applyProfileAnswers,
  createStudioImageBlock,
  createStudioLink,
  extractYoutubePlaylistId,
  loadStudioContent,
  saveHomeSettings,
  saveStudioBlock,
  saveStudioLink,
  saveStudioProfile,
  saveStudioSocialOrder,
  saveStudioSection,
  parseMarkdown,
  previewProfileAnswers,
  stringifyMarkdown,
  validateProfileAnswers,
} from './profile-content.mjs';
import { FORTUNE_GRADES, FortuneConflictError, loadFortuneBucket, restoreFortuneBucket, saveFortuneBucket, validateFortuneBucket } from './fortune-content.mjs';
import { resolvePackageBin } from './package-bin.mjs';
import { StudioRequestError, studioErrorResponse, validateStudioRequest } from './studio-request-security.mjs';
import { atomicWriteFile, atomicWriteText } from './file-writes.mjs';
import { buildThemeCss, colorContrast, createThemePalette, normalizeThemeColor } from './theme-color.mjs';
import {
  createProfileAnswersFromStudioContent,
  serializeProfileAnswers,
} from './profile-answers.mjs';
import {
  createContentSafetyMdastPlugin,
  embedFramePolicy,
  enforceContentSafety,
  isSafeHttpUrl,
  isSafeImagePath,
  isSafeImageSource,
  isSafeInlineEmbedUrl,
  isSafeMarkdownUrl,
  isSafeProfileUrl,
} from './content-safety.mjs';
import { createSettingsZip, readSettingsZip, SETTINGS_PACKAGE_LIMITS, validateSettingsPackageExport } from '../src/scripts/settings-package.js';
import { resolveOnlineStudioAccess } from './studio-access.mjs';
import { extractIframeSource, normalizeEmbedSource } from './embed-source.mjs';
import { contentText, contentTextArray, contentTextMax } from './content-text-schema.mjs';
import { applyProfileProjectUpdate, planProfileProjectUpdate, prepareProfileProjectUpdate, saveFortuneProject } from './profile-project.mjs';
import { createSatteriMarkdownProcessor } from '@astrojs/markdown-satteri';
import { fromHtml } from 'hast-util-from-html';
import { toHtml } from 'hast-util-to-html';
import { renderPreviewMarkdown } from '../src/scripts/preview-markdown.js';
import { findLocalPort, listenLocalServer, studioApiUrl, studioPort } from './studio-network.mjs';
import { PROFILE_PRESETS, applyProfilePreset } from './profile-presets.mjs';
import { normalizePublicUrl, validateSharing } from './profile-sharing.mjs';
import { githubPagesUrlFromRemote, resolveStudioPublicUrl } from './studio-public-url.mjs';
import { arrangeHome, createProfileViews, h, slot, viewToHtml } from './profile-view.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'profile-tools-'));

async function createProjectCopy(name) {
  const root = path.join(temporaryRoot, name);
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'public'), { recursive: true });
  await cp(path.join(projectRoot, 'src', 'content'), path.join(root, 'src', 'content'), { recursive: true });
  await cp(path.join(projectRoot, 'public', 'images'), path.join(root, 'public', 'images'), { recursive: true });
  return root;
}

after(() => rm(temporaryRoot, { recursive: true, force: true }));

// Cases run in order and share these fixtures. Each case reports on its own, so
// one failure no longer hides the rest; rerun a single case with
//   node --test --test-name-pattern="<name>" scripts/verify-profile-tools.mjs
let presetRoot, presetSource, notionIframe, answers, answersSchema, minimalAnswers;
let sensitiveRefusalAnswers, invalidUrlAnswers, lunaAnswers, pngA, pngB, dataUrl;
let answersPreview, minimalPreview, sensitiveRefusalPreview, lunaPreview, numericTextAnswers, currentStudioContent;
let exportedCurrentAnswers, serializedCurrentAnswers, fixedTimestamp, result, social, reorderedSocials;
let featured, imageBlock, home, turntable, about, visibleSocials;
let visibleFeatured, visibleSections;

test('版面預設組合只改外觀並可往返', async () => {
  presetRoot = await createProjectCopy('presets');
  presetSource = createProfileAnswersFromStudioContent(await loadStudioContent(presetRoot));
  for (const preset of PROFILE_PRESETS) {
    const next = validateProfileAnswers(applyProfilePreset(presetSource, preset.id));
    for (const key of ['identity', 'media', 'socials', 'links', 'sections', 'imageBlocks', 'embedBlocks', 'playlist', 'fortune', 'features']) assert.deepEqual(next[key], presetSource[key], `${preset.id} preserves ${key}`);
    await applyProfileAnswers(presetRoot, next);
    const restored = createProfileAnswersFromStudioContent(await loadStudioContent(presetRoot));
    assert.deepEqual(restored.appearance, next.appearance);
    assert.deepEqual(restored.playlist, next.playlist);
    assert.deepEqual(restored.imageBlocks, next.imageBlocks);
  }
  assert.throws(() => validateProfileAnswers({ ...presetSource, appearance: { hiddenSections: ['about', 'about'] } }), /隱藏板塊/);
  assert.throws(() => validateProfileAnswers({ ...presetSource, appearance: { showImages: 'false' } }), /布林/);
});

test('公開網址推導與分享設定', async () => {
  assert.equal(normalizePublicUrl('https://cards.example/my-profile/'), 'https://cards.example/my-profile/');
  for (const remote of ['https://github.com/SomeUser/profile.git', 'git@github.com:SomeUser/profile.git', 'ssh://git@github.com/SomeUser/profile.git']) {
    assert.equal(githubPagesUrlFromRemote(remote), 'https://someuser.github.io/profile/');
  }
  assert.equal(githubPagesUrlFromRemote('https://github.com/SomeUser/SomeUser.github.io.git'), 'https://someuser.github.io/');
  assert.equal(githubPagesUrlFromRemote('https://github.com/SomeUser/astro-personal-profile-template.git'), 'https://someuser.github.io/astro-personal-profile-template/');
  for (const remote of ['', '/local/repo', 'https://gitlab.com/user/profile', 'https://github.com/user/profile/extra', 'https://github.com/user/profile?secret=1']) {
    assert.equal(githubPagesUrlFromRemote(remote), '');
  }
  assert.equal(await resolveStudioPublicUrl({ isDev: false, projectRoot, site: 'https://someuser.github.io', base: '/profile' }), 'https://someuser.github.io/profile/');
  assert.equal(await resolveStudioPublicUrl({ isDev: true, projectRoot, site: 'https://custom.example', base: '/' }), 'https://custom.example/');
  assert.equal(await resolveStudioPublicUrl({ isDev: false, projectRoot, site: 'http://localhost:4321' }), '');
  assert.equal(await resolveStudioPublicUrl({ isDev: true, projectRoot: temporaryRoot, site: 'http://localhost:4321' }), '');
  for (const url of ['javascript:alert(1)', 'http://cards.example', 'https://localhost:4321/', 'https://127.0.0.1/', 'https://user:password@cards.example/', 'https://cards.example/?private=1']) assert.throws(() => normalizePublicUrl(url));
  assert.throws(() => validateSharing({ enabled: 'false' }), /布林/);
  const shareAnswers = { ...presetSource, sharing: { enabled: false, publicUrl: 'https://cards.example/my-profile/', showTemplateCredit: false }, media: { ...presetSource.media, socialImage: 'https://cdn.example/cover.png' } };
  await applyProfileAnswers(presetRoot, shareAnswers);
  const shareContent = await loadStudioContent(presetRoot);
  assert.equal(shareContent.profile.socialImage, shareAnswers.media.socialImage);
  const shareRestored = createProfileAnswersFromStudioContent(shareContent);
  assert.deepEqual(shareRestored.sharing, shareAnswers.sharing);
  assert.equal(shareRestored.media.socialImage, shareAnswers.media.socialImage);
  await applyProfileAnswers(presetRoot, { version: 1, applyMode: 'merge', sharing: { enabled: true } });
  assert.deepEqual((await loadStudioContent(presetRoot)).profile.sharing, { ...shareAnswers.sharing, enabled: true });
  await applyProfileAnswers(presetRoot, { version: 1, applyMode: 'merge', media: { socialImage: '' } });
  assert.equal((await loadStudioContent(presetRoot)).profile.socialImage, undefined);
});

test('Studio 連接埠解析與備援', async () => {
  assert.equal(studioPort(undefined, 4322), 4322);
  assert.equal(studioPort('0', 4322), 0);
  for (const value of ['-1', '65536', 'abc', '4322.5']) assert.throws(() => studioPort(value, 4322), /連接埠/);
  assert.equal(studioApiUrl(true, { STUDIO_PORT: '54321' }), 'http://localhost:54321');
  assert.equal(studioApiUrl(false, { STUDIO_PORT: '54321' }), 'http://localhost:4322');
  assert.equal(studioApiUrl(false, { STUDIO_PORT: 'invalid' }), 'http://localhost:4322');
  const occupied = createTcpServer();
  const fallbackServer = createTcpServer();
  try {
    const occupiedPort = await listenLocalServer(occupied, 0);
    let fallbackReason;
    const actualPort = await listenLocalServer(fallbackServer, occupiedPort, (_, __, reason) => { fallbackReason = reason; });
    assert.notEqual(actualPort, occupiedPort);
    assert.equal(fallbackReason, 'EADDRINUSE');
    assert.equal(fallbackServer.address().address, '127.0.0.1');
  } finally {
    await Promise.all([occupied, fallbackServer].filter((server) => server.listening).map((server) => new Promise((resolve) => server.close(resolve))));
  }
  // Windows port exclusions report EACCES even though no process is listening.
  const excluded = new EventEmitter();
  const attemptedPorts = [];
  excluded.listen = ({ port }) => {
    attemptedPorts.push(port);
    queueMicrotask(() => port === 4322
      ? excluded.emit('error', Object.assign(new Error('reserved'), { code: 'EACCES' }))
      : excluded.emit('listening'));
  };
  excluded.address = () => ({ port: 54321 });
  assert.equal(await listenLocalServer(excluded, 4322), 54321);
  assert.deepEqual(attemptedPorts, [4322, 14322]);
  const availablePort = await findLocalPort(0);
  const releasedProbe = createTcpServer();
  try {
    assert.equal(await listenLocalServer(releasedProbe, availablePort), availablePort);
  } finally {
    if (releasedProbe.listening) await new Promise((resolve) => releasedProbe.close(resolve));
  }
});

test('Markdown 序列化與正式、預覽語法一致', async () => {
  const multilineFields = { displayName: '第一行\n第二行', title: '引號 " 與反斜線 \\ 路徑', tags: ['一\n二', '1e3', 'NULL', '2026-09-08', 'tab\there', 'CR\rLF\nNEL\u0085LS\u2028PS\u2029', 'control\u0080'] };
  assert.deepEqual(parseMarkdown(stringifyMarkdown(multilineFields)).data, multilineFields);
  assert.equal(parseMarkdown('---\ntitle: >-\n  第一行\n  第二行\n---\n').data.title, '第一行 第二行');
  assert.throws(() => parseMarkdown('---\ntitle: [unfinished\n---\n'));
  const formalMarkdown = await createSatteriMarkdownProcessor({ mdastPlugins: [createContentSafetyMdastPlugin()] });
  // Compare parsed markup so equivalent HTML entities do not mask real DOM differences.
  const compactHtml = (html) => toHtml(fromHtml(html, { fragment: true })).trim().replace(/>\s+</g, '><');
  for (const source of [
    '- 第一項\n- 第二項\n\n*斜體*與**粗體**\n\n> 引用',
    '1. 第一項\n2. 第二項\n\n`inline code`\n\n~~刪除~~',
    '[公開連結](https://example.com/path?q=1) 與 [頁內連結](#about-heading)',
    '| A | B |\n| --- | --- |\n| 1 | 2 |',
    '## 標題 &amp; *斜體*\n\n## 標題 &amp; *斜體*\n\n[前往標題](#標題--斜體)',
    '### *A* ![Cat](https://example.com/a.png) `x`\n\n[前往標題](#a--x)',
    'A[^1]\n\n[^1]: Footnote',
    '第一個[^note]，再次引用[^note]。\n\n[^note]: **粗體**註腳\n\n    第二段。',
    '未知註腳[^missing]。\n\n[^unused]: 不應顯示',
    '<script>alert(1)</script>',
    '文字 <img src=x onerror=alert(1)> 後文',
  ]) {
    assert.equal(compactHtml(renderPreviewMarkdown(source)), compactHtml((await formalMarkdown.render(source)).code));
  }
  for (const source of ['[unsafe](javascript:alert%281%29)', '![unsafe](data:text/html,hello)', '[unsafe](javascript&colon;alert%281%29)']) {
    assert.doesNotMatch(renderPreviewMarkdown(source), /<(a|img)\b/);
    await assert.rejects(formalMarkdown.render(source), /blocked or invalid protocol/);
  }
  assert.doesNotMatch(renderPreviewMarkdown('<script>alert(1)</script>'), /<script/i);
  const quotedFootnote = fromHtml(renderPreviewMarkdown('文字[^a"onclick="alert(1)]。\n\n[^a"onclick="alert(1)]: 安全註腳'), { fragment: true });
  const assertNoEventHandlers = (node) => {
    for (const name of Object.keys(node.properties || {})) assert.doesNotMatch(name, /^on/i);
    node.children?.forEach(assertNoEventHandlers);
  };
  assertNoEventHandlers(quotedFootnote);
  for (const url of ['https://example.com?q=&#9999999999;', 'https://example.com?q=&#x110000;']) {
    assert.doesNotThrow(() => renderPreviewMarkdown(`[連結](${url})`));
    await assert.doesNotReject(formalMarkdown.render(`[連結](${url})`));
  }
  assert.equal(contentText.parse(12345), '12345');
  assert.equal(contentText.parse('12345'), '12345');
  assert.deepEqual(contentTextArray.parse([101, '202']), ['101', '202']);
  assert.equal(contentTextMax(3).parse(123), '123');
  assert.equal(contentText.safeParse(true).success, false);
  assert.equal(contentText.safeParse(null).success, false);
  assert.equal(contentText.safeParse({ value: 123 }).success, false);
  assert.equal(contentText.safeParse(Number.POSITIVE_INFINITY).success, false);
  assert.equal(contentTextMax(3).safeParse(1234).success, false);
  assert.equal(resolveOnlineStudioAccess({ mode: 'off', isDev: true }), true);
  assert.equal(resolveOnlineStudioAccess({ mode: 'auto', repository: 'someone/fork' }), false);
  assert.equal(resolveOnlineStudioAccess({
    mode: 'auto',
    repository: 'Jwander0820/astro-personal-profile-template',
    allowedRepositories: 'jwander0820/astro-personal-profile-template, someone/preview',
  }), true);
  assert.equal(resolveOnlineStudioAccess({
    mode: 'auto',
    siteUrl: 'https://example.com/profile/',
    allowedSites: 'https://example.com/profile',
  }), true);
  assert.equal(resolveOnlineStudioAccess({ mode: 'public' }), true);
  assert.throws(() => resolveOnlineStudioAccess({ mode: 'private' }), /auto、public 或 off/);
});

test('iframe 內嵌來源解析', async () => {
  notionIframe = '<iframe src="https://jwander.notion.site/ebd/page?v=view&amp;mode=full" width="100%" height="600" frameborder="0" allowfullscreen />';
  assert.deepEqual(extractIframeSource(notionIframe), {
    url: 'https://jwander.notion.site/ebd/page?v=view&mode=full',
    height: 600,
  });
  assert.deepEqual(normalizeEmbedSource(notionIframe), {
    url: 'https://jwander.notion.site/ebd/page?v=view&mode=full',
    provider: 'notion',
    height: 600,
    fromIframe: true,
  });
  assert.deepEqual(
    normalizeEmbedSource('https://www.youtube.com/watch?v=vfQvkPAjmws&si=tracking'),
    {
      url: 'https://www.youtube.com/embed/vfQvkPAjmws',
      provider: 'youtube',
      fromIframe: false,
    },
  );
  assert.equal(
    normalizeEmbedSource('https://www.youtube-nocookie.com/embed/vfQvkPAjmws').url,
    'https://www.youtube-nocookie.com/embed/vfQvkPAjmws',
  );
  assert.deepEqual(
    normalizeEmbedSource('<iframe width="560" height="315" src="https://www.youtube.com/embed/vfQvkPAjmws?si=tracking" allowfullscreen></iframe>'),
    {
      url: 'https://www.youtube.com/embed/vfQvkPAjmws',
      provider: 'youtube',
      height: 320,
      fromIframe: true,
    },
  );
  assert.throws(
    () => normalizeEmbedSource('<iframe src="javascript:alert(1)"></iframe>'),
    /iframe 的 src 必須是公開的 http\(s\) 網址/,
  );
});

test('專案交易：社群封面寫入與無變更不動檔案', async () => {
  await mkdir(path.join(temporaryRoot, 'src'), { recursive: true });
  await cp(path.join(projectRoot, 'src', 'content'), path.join(temporaryRoot, 'src', 'content'), { recursive: true });
  answers = JSON.parse(await readFile(path.join(projectRoot, 'profile.answers.example.json'), 'utf8'));
  answersSchema = JSON.parse(await readFile(path.join(projectRoot, 'docs', 'profile-answers.schema.json'), 'utf8'));
  minimalAnswers = JSON.parse(await readFile(path.join(projectRoot, 'docs', 'ai', 'examples', 'minimal.json'), 'utf8'));
  sensitiveRefusalAnswers = JSON.parse(await readFile(path.join(projectRoot, 'docs', 'ai', 'examples', 'sensitive-data-refusal.json'), 'utf8'));
  invalidUrlAnswers = JSON.parse(await readFile(path.join(projectRoot, 'docs', 'ai', 'examples', 'invalid-url.json'), 'utf8'));
  lunaAnswers = JSON.parse(await readFile(path.join(projectRoot, 'docs', 'ai', 'examples', 'luna-persona.json'), 'utf8'));
  const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  pngA = Buffer.from([...pngHeader, 0x01]);
  pngB = Buffer.from([...pngHeader, 0x02]);
  dataUrl = (buffer) => `data:image/png;base64,${buffer.toString('base64')}`;
  const socialRoot = await createProjectCopy('social-cover-project');
  await atomicWriteFile(path.join(socialRoot, 'public/images/social.png'), pngA);
  const socialPayload = { answers: { version: 1, applyMode: 'merge', media: { socialImage: '/images/social.png' }, sharing: { publicUrl: 'https://cards.example/profile/' } }, images: [{ path: '/images/social.png', dataUrl: dataUrl(pngB) }] };
  const socialPlan = await planProfileProjectUpdate(socialRoot, socialPayload);
  const socialResult = await applyProfileProjectUpdate(socialRoot, { ...socialPayload, expectedPlanToken: socialPlan.token });
  const socialPath = socialResult.answers.media.socialImage;
  assert.notEqual(socialPath, '/images/social.png');
  assert.deepEqual(await readFile(path.join(socialRoot, 'public', socialPath)), pngB);
  assert.deepEqual(await readFile(path.join(socialRoot, 'public/images/social.png')), pngA);
  assert.equal((await loadStudioContent(socialRoot)).profile.socialImage, socialPath);
  const socialProfilePath = path.join(socialRoot, 'src/content/profile/main.md');
  const socialMtime = (await stat(socialProfilePath)).mtimeMs;
  const socialNoop = await applyProfileProjectUpdate(socialRoot, { answers: { version: 1, applyMode: 'merge', media: { socialImage: socialPath } } });
  assert.equal(socialNoop.plan.changes.length, 0);
  assert.equal((await stat(socialProfilePath)).mtimeMs, socialMtime);
});

test('專案交易：連結圖示往返與媒體重新命名', async () => {
  // Link icons survive answer/content round trips and transactional media renaming.
  assert.equal(answersSchema.properties.links.items.properties.image.$ref, '#/$defs/imageSource');
  const iconLink = { id: 'custom-icon', title: 'Custom icon', url: 'https://example.com', description: 'Icon fixture', icon: 'github', image: '/images/link-icon.png' };
  const iconRoot = await createProjectCopy('link-icon-project');
  const originalIconPath = path.join(iconRoot, 'public/images/link-icon.png');
  await atomicWriteFile(originalIconPath, pngA);
  const iconPayload = {
    answers: { version: 1, applyMode: 'merge', links: [iconLink] },
    images: [{ path: iconLink.image, dataUrl: dataUrl(pngB) }],
  };
  const iconPlan = await planProfileProjectUpdate(iconRoot, iconPayload);
  const renamedIcon = iconPlan.imageReplacements[iconLink.image];
  assert.match(renamedIcon, /^\/images\/link-icon-[a-f0-9]{10}\.png$/);
  const iconResult = await applyProfileProjectUpdate(iconRoot, { ...iconPayload, expectedPlanToken: iconPlan.token });
  assert.equal(iconResult.answers.links.find((link) => link.id === iconLink.id).image, renamedIcon);
  assert.deepEqual(await readFile(originalIconPath), pngA);
  assert.deepEqual(await readFile(path.join(iconRoot, 'public', renamedIcon)), pngB);
  const iconContentPath = path.join(iconRoot, 'src/content/links/generated-link-custom-icon.md');
  assert.equal(parseMarkdown(await readFile(iconContentPath, 'utf8')).data.image, renamedIcon);
  const exportedIcon = createProfileAnswersFromStudioContent(await loadStudioContent(iconRoot)).links.find((link) => link.id === iconLink.id);
  assert.equal(exportedIcon.image, renamedIcon);
  assert.equal(exportedIcon.icon, 'github');
  const iconMtime = (await stat(iconContentPath)).mtimeMs;
  const iconNoop = await applyProfileProjectUpdate(iconRoot, { answers: { version: 1, applyMode: 'merge', links: [exportedIcon] } });
  assert.equal(iconNoop.plan.changes.length, 0);
  assert.equal((await stat(iconContentPath)).mtimeMs, iconMtime);

  const remoteIcon = { ...iconLink, image: 'https://images.example/icon.webp' };
  await applyProfileProjectUpdate(iconRoot, { answers: { version: 1, applyMode: 'merge', links: [remoteIcon] } });
  assert.equal(parseMarkdown(await readFile(iconContentPath, 'utf8')).data.image, remoteIcon.image);
  await applyProfileProjectUpdate(iconRoot, { answers: { version: 1, applyMode: 'merge', links: [{ ...iconLink, image: '' }] } });
  const clearedIcon = parseMarkdown(await readFile(iconContentPath, 'utf8')).data;
  assert.equal(clearedIcon.image, undefined);
  assert.equal(clearedIcon.icon, 'github');
  for (const image of ['http://images.example/icon.png', '/images/../private.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA']) {
    assert.throws(() => validateProfileAnswers({ ...minimalAnswers, links: [{ ...iconLink, image }] }), (error) => error.path === 'links.0.image');
  }
});

test('專案交易：被拒絕的更新不留下任何檔案', async () => {
  const rejectedProjectRoot = await createProjectCopy('rejected-project-update');
  const rejectedProfilePath = path.join(rejectedProjectRoot, 'src', 'content', 'profile', 'main.md');
  const rejectedProfileBefore = await readFile(rejectedProfilePath);
  await assert.rejects(
    applyProfileProjectUpdate(rejectedProjectRoot, {
      answers: { ...minimalAnswers, identity: { ...minimalAnswers.identity, displayName: '' } },
      images: [{ path: '/images/profile-image.png', dataUrl: dataUrl(pngA) }],
    }),
    /顯示名稱/,
  );
  assert.deepEqual(await readFile(rejectedProfilePath), rejectedProfileBefore);
  await assert.rejects(
    readFile(path.join(rejectedProjectRoot, 'public', 'images', 'profile-image.png')),
    (error) => error?.code === 'ENOENT',
  );
});

test('專案交易：圖片檔名衝突改用新檔名', async () => {
  const collisionRoot = await createProjectCopy('collision-project-update');
  const collisionPath = path.join(collisionRoot, 'public', 'images', 'profile-image.png');
  await atomicWriteFile(collisionPath, pngA);
  const collisionProfilePath = path.join(collisionRoot, 'src', 'content', 'profile', 'main.md');
  const collisionProfileBefore = await readFile(collisionProfilePath);
  const collisionPayload = {
    answers: { ...minimalAnswers, media: { ...minimalAnswers.media, avatar: '/images/profile-image.png' } },
    images: [{ path: '/images/profile-image.png', dataUrl: dataUrl(pngB) }],
  };
  const collisionPlan = await planProfileProjectUpdate(collisionRoot, collisionPayload);
  const resolvedCollisionPath = collisionPlan.imageReplacements['/images/profile-image.png'];
  assert.match(resolvedCollisionPath, /^\/images\/profile-image-[a-f0-9]{10}\.png$/);
  assert.deepEqual(await readFile(collisionPath), pngA, 'planning and collision handling must not overwrite an existing image');
  assert.deepEqual(await readFile(collisionProfilePath), collisionProfileBefore, 'planning must not update content');
  await assert.rejects(
    readFile(path.join(collisionRoot, 'public', resolvedCollisionPath)),
    (error) => error?.code === 'ENOENT',
  );
  const collisionResult = await applyProfileProjectUpdate(collisionRoot, collisionPayload);
  assert.equal(collisionResult.answers.media.avatar, resolvedCollisionPath);
  assert.deepEqual(await readFile(collisionPath), pngA);
  assert.deepEqual(await readFile(path.join(collisionRoot, 'public', resolvedCollisionPath)), pngB);
});

test('專案交易：merge 模式保留未指定內容', async () => {
  const mergeRoot = await createProjectCopy('merge-project-update');
  const preservedLinkPath = path.join(mergeRoot, 'src', 'content', 'links', 'github.md');
  const preservedEmbedPath = path.join(mergeRoot, 'src', 'content', 'blocks', 'notion-embed.md');
  const [preservedLink, preservedEmbed] = await Promise.all([
    readFile(preservedLinkPath),
    readFile(preservedEmbedPath),
  ]);
  const mergeResult = await applyProfileProjectUpdate(mergeRoot, {
    answers: {
      version: 1,
      applyMode: 'merge',
      identity: { title: 'Merged title' },
    },
  });
  assert.equal(mergeResult.content.profile.title, 'Merged title');
  assert.deepEqual(await readFile(preservedLinkPath), preservedLink);
  assert.deepEqual(await readFile(preservedEmbedPath), preservedEmbed);
  assert.equal(mergeResult.plan.changes.some((change) => change.file.startsWith('src/content/links/')), false);
  assert.equal(mergeResult.plan.changes.some((change) => change.file === 'src/content/blocks/notion-embed.md'), false);
  await assert.rejects(
    planProfileProjectUpdate(mergeRoot, { answers: { version: 1, applyMode: 'merge', inventedField: true } }),
    /inventedField/,
  );
  await assert.rejects(
    planProfileProjectUpdate(mergeRoot, {
      answers: { version: 1, applyMode: 'merge', identity: { title: 'No image update' } },
      images: [{ path: '/images/unreferenced.png', dataUrl: dataUrl(pngA) }],
    }),
    /未被這次更新引用/,
  );
});

test('專案交易：計畫 token 必須相符', async () => {
  const planTokenRoot = await createProjectCopy('plan-token-project-update');
  const tokenPayload = {
    answers: { version: 1, applyMode: 'merge', identity: { title: 'Confirmed plan' } },
  };
  const tokenPlan = await planProfileProjectUpdate(planTokenRoot, tokenPayload);
  assert.match(tokenPlan.token, /^[a-f0-9]{64}$/);
  await applyProfileProjectUpdate(planTokenRoot, {
    answers: { version: 1, applyMode: 'merge', identity: { title: 'Intervening update' } },
  });
  await assert.rejects(
    applyProfileProjectUpdate(planTokenRoot, { ...tokenPayload, expectedPlanToken: tokenPlan.token }),
    /預覽後改變/,
  );
  assert.equal((await loadStudioContent(planTokenRoot)).profile.title, 'Intervening update');
});

test('專案交易：過期計畫不可覆蓋較新的寫入', async () => {
  const conflictRoot = await createProjectCopy('conflicting-project-update');
  const firstPrepared = await prepareProfileProjectUpdate(conflictRoot, {
    answers: { version: 1, applyMode: 'merge', identity: { title: 'First plan' } },
  });
  const stalePrepared = await prepareProfileProjectUpdate(conflictRoot, {
    answers: { version: 1, applyMode: 'merge', identity: { title: 'Stale plan' } },
  });
  try {
    await firstPrepared.commit();
    await assert.rejects(stalePrepared.commit(), /請重新預覽再儲存/);
    assert.equal((await loadStudioContent(conflictRoot)).profile.title, 'First plan');
  } finally {
    await firstPrepared.dispose();
    await stalePrepared.dispose();
  }
});

test('回答檔預覽、iframe 輸入與數字文字正規化', async () => {
  answersPreview = previewProfileAnswers(answers);
  minimalPreview = previewProfileAnswers(minimalAnswers);
  sensitiveRefusalPreview = previewProfileAnswers(sensitiveRefusalAnswers);
  lunaPreview = previewProfileAnswers(lunaAnswers);
  const iframeAnswers = validateProfileAnswers({
    ...minimalAnswers,
    embedBlocks: [{
      id: 'notion-notes',
      title: 'Notion notes',
      url: notionIframe,
      embedMode: 'inline',
    }],
  });
  assert.equal(iframeAnswers.embedBlocks[0].url, 'https://jwander.notion.site/ebd/page?v=view&mode=full');
  assert.equal(iframeAnswers.embedBlocks[0].provider, 'notion');
  assert.equal(iframeAnswers.embedBlocks[0].height, 600);
  numericTextAnswers = structuredClone(answers);
  numericTextAnswers.identity = {
    ...numericTextAnswers.identity,
    displayName: 2026,
    title: 101,
    location: 886,
    tagline: [1, 2],
    bio: 314159,
  };
  numericTextAnswers.socials[0].title = 1024;
  numericTextAnswers.links[0] = {
    ...numericTextAnswers.links[0],
    title: 2048,
    description: 4096,
    style: 'subtle',
    tags: [8192],
  };
  numericTextAnswers.sections[0] = {
    ...numericTextAnswers.sections[0],
    title: 16384,
    description: 32768,
    tags: [65536],
  };
  numericTextAnswers.imageBlocks[0] = {
    ...numericTextAnswers.imageBlocks[0],
    title: 131072,
    imageAlt: 262144,
    description: 524288,
    tags: [1048576],
  };
  numericTextAnswers.playlist = {
    youtubePlaylistId: 'PL1234567890abcdef',
    title: 2097152,
    description: 4194304,
  };
  numericTextAnswers.fortune = {
    ...numericTextAnswers.fortune,
    title: 8388608,
    description: 16777216,
    fortunes: numericTextAnswers.fortune.fortunes.map((fortune, index) => ({
      ...fortune,
      message: 33554432 + index,
      ...(index === 0 ? { note: 67108864 } : {}),
    })),
  };
  const normalizedNumericTextAnswers = validateProfileAnswers(numericTextAnswers);
  assert.equal(normalizedNumericTextAnswers.identity.displayName, '2026');
  assert.equal(normalizedNumericTextAnswers.identity.title, '101');
  assert.equal(normalizedNumericTextAnswers.identity.location, '886');
  assert.deepEqual(normalizedNumericTextAnswers.identity.tagline, ['1', '2']);
  assert.equal(normalizedNumericTextAnswers.identity.bio, '314159');
  assert.equal(normalizedNumericTextAnswers.socials[0].title, '1024');
  assert.equal(normalizedNumericTextAnswers.links[0].title, '2048');
  assert.equal(normalizedNumericTextAnswers.links[0].description, '4096');
  assert.equal(normalizedNumericTextAnswers.links[0].style, 'subtle');
  assert.deepEqual(normalizedNumericTextAnswers.links[0].tags, ['8192']);
  assert.equal(normalizedNumericTextAnswers.sections[0].title, '16384');
  assert.equal(normalizedNumericTextAnswers.sections[0].description, '32768');
  assert.deepEqual(normalizedNumericTextAnswers.sections[0].tags, ['65536']);
  assert.equal(normalizedNumericTextAnswers.imageBlocks[0].title, '131072');
  assert.equal(normalizedNumericTextAnswers.imageBlocks[0].imageAlt, '262144');
  assert.equal(normalizedNumericTextAnswers.imageBlocks[0].description, '524288');
  assert.deepEqual(normalizedNumericTextAnswers.imageBlocks[0].tags, ['1048576']);
  assert.equal(normalizedNumericTextAnswers.playlist.title, '2097152');
  assert.equal(normalizedNumericTextAnswers.playlist.description, '4194304');
  assert.equal(normalizedNumericTextAnswers.fortune.title, '8388608');
  assert.equal(normalizedNumericTextAnswers.fortune.description, '16777216');
  assert.equal(normalizedNumericTextAnswers.fortune.fortunes[0].message, '33554432');
  assert.equal(normalizedNumericTextAnswers.fortune.fortunes[0].note, '67108864');
  assert.match(serializeProfileAnswers(numericTextAnswers), /"displayName": "2026"/);
  const numericMarkdown = stringifyMarkdown({
    title: normalizedNumericTextAnswers.links[0].title,
    tags: normalizedNumericTextAnswers.links[0].tags,
  }, normalizedNumericTextAnswers.links[0].description);
  assert.match(numericMarkdown, /^title: "2048"$/m);
  assert.match(numericMarkdown, /^tags: \["8192"\]$/m);
  const numericMarkdownRoundTrip = parseMarkdown(numericMarkdown);
  assert.equal(numericMarkdownRoundTrip.data.title, '2048');
  assert.deepEqual(numericMarkdownRoundTrip.data.tags, ['8192']);
  assert.equal(numericMarkdownRoundTrip.body, '4096');
  assert.throws(
    () => validateProfileAnswers({
      ...numericTextAnswers,
      identity: { ...numericTextAnswers.identity, displayName: true },
    }),
    /顯示名稱格式不正確/,
  );
});

test('現有內容可匯出為完整回答檔', async () => {
  currentStudioContent = await loadStudioContent(temporaryRoot);
  exportedCurrentAnswers = createProfileAnswersFromStudioContent(currentStudioContent);
  assert.equal(exportedCurrentAnswers.$schema, './docs/profile-answers.schema.json');
  assert.equal(typeof exportedCurrentAnswers.identity.displayName, 'string');
  assert.ok(exportedCurrentAnswers.identity.displayName.trim().length > 0);
  assert.equal(exportedCurrentAnswers.identity.displayName, currentStudioContent.profile.displayName);
  const expectedSocialCount = currentStudioContent.links.filter(
    (link) => link.data.visible !== false && link.data.group === 'social' && link.data.layout === 'icon',
  ).length;
  const expectedFeaturedLinkCount = currentStudioContent.links.filter(
    (link) => link.data.visible !== false
      && ['main', 'featured'].includes(link.data.group)
      && link.data.layout === 'card',
  ).length;
  const expectedSectionCount = currentStudioContent.sections.filter(
    (section) => section.data.visible !== false,
  ).length;
  assert.equal(exportedCurrentAnswers.socials.length, expectedSocialCount);
  assert.equal(exportedCurrentAnswers.links.length, expectedFeaturedLinkCount);
  assert.equal(exportedCurrentAnswers.sections.length, expectedSectionCount);
  assert.ok(exportedCurrentAnswers.fortune.fortunes.length > 0);
  assert.equal(answersPreview.summary.fortuneCount, 2);
  assert.equal('fortune' in minimalPreview.answers, false, '舊版回答檔未提供 fortune 時必須保持向下相容');
  assert.doesNotThrow(() => validateProfileAnswers(exportedCurrentAnswers));
  const contentWithoutOptionalCards = {
    ...structuredClone(currentStudioContent),
    links: currentStudioContent.links.map((link) => ({
      ...structuredClone(link),
      data: { ...structuredClone(link.data), visible: false },
    })),
    sections: currentStudioContent.sections.map((section) => ({
      ...structuredClone(section),
      data: { ...structuredClone(section.data), visible: false },
    })),
  };
  const answersWithoutOptionalCards = createProfileAnswersFromStudioContent(contentWithoutOptionalCards);
  assert.deepEqual(answersWithoutOptionalCards.socials, []);
  assert.deepEqual(answersWithoutOptionalCards.links, []);
  assert.deepEqual(answersWithoutOptionalCards.sections, []);
  assert.doesNotThrow(() => validateProfileAnswers(answersWithoutOptionalCards));
  serializedCurrentAnswers = serializeProfileAnswers(exportedCurrentAnswers);
  assert.match(serializedCurrentAnswers, /^\{\n  "\$schema": "\.\/docs\/profile-answers\.schema\.json"/);
  assert.ok(serializedCurrentAnswers.endsWith('\n'));
  const astroCli = await resolvePackageBin('astro');
  assert.match(astroCli, /[\\/]astro[\\/]bin[\\/]astro\.mjs$/);
  assert.match(await readFile(astroCli, 'utf8'), /astro/);
  assert.equal(normalizeThemeColor('#7a58a6'), '#7A58A6');
  assert.equal(normalizeThemeColor('abc'), '#AABBCC');
  assert.equal(normalizeThemeColor('#12GG34'), null);
});

test('主題色盤對比', async () => {
  const brightPalette = createThemePalette('#FFFFFF');
  assert.ok(colorContrast(brightPalette.light.accent, '#FFFFFF') >= 4.5);
  assert.ok(colorContrast(brightPalette.dark.accent, '#15111B') >= 4.5);
  const tealPalette = createThemePalette('#137C8B');
  assert.match(tealPalette.light['turntable-record-label-bg'], /#137C8B/);
  assert.match(tealPalette.dark['turntable-record-label-bg'], /^radial-gradient/);
  assert.match(buildThemeCss('#3568A8'), /:root\[data-theme="dark"\]/);
});

test('原子寫入在內容相同時保留 mtime', async () => {
  const unchangedWritePath = path.join(temporaryRoot, 'unchanged-write.txt');
  assert.equal(await atomicWriteText(unchangedWritePath, 'same content'), true);
  fixedTimestamp = new Date('2001-01-01T00:00:00.000Z');
  await utimes(unchangedWritePath, fixedTimestamp, fixedTimestamp);
  const timestampBeforeNoOp = (await stat(unchangedWritePath)).mtimeMs;
  assert.equal(await atomicWriteText(unchangedWritePath, 'same content'), false);
  assert.equal((await stat(unchangedWritePath)).mtimeMs, timestampBeforeNoOp);
  assert.equal(await atomicWriteText(unchangedWritePath, 'updated content'), true);
  assert.equal(await readFile(unchangedWritePath, 'utf8'), 'updated content');
});

test('套用回答檔與 Studio 單項儲存', async () => {
  await applyProfileAnswers(temporaryRoot, answers);
  await applyProfileAnswers(temporaryRoot, answersPreview.answers);
  const numericAppliedResult = await applyProfileAnswers(temporaryRoot, numericTextAnswers);
  const numericAppliedLink = numericAppliedResult.links.find((link) => link.id === `generated-link-${numericTextAnswers.links[0].id}`);
  assert.equal(numericAppliedLink?.data.title, '2048');
  assert.equal(typeof numericAppliedLink?.data.title, 'string');
  assert.equal(numericAppliedLink?.data.style, 'subtle');
  assert.equal(numericAppliedLink?.body, '4096');
  result = await applyProfileAnswers(temporaryRoot, answers);
  assert.equal(result.blocks.find((block) => block.id === 'fortune')?.data.title, answers.fortune.title);
  assert.equal(result.fortunes.length, answers.fortune.fortunes.length);
  const playlist = { youtubePlaylistId: 'PL1234567890abcdef', style: 'silver-violet' };
  const styled = await applyProfileAnswers(temporaryRoot, { version: 1, applyMode: 'merge', playlist });
  assert.equal(styled.blocks.find((block) => block.id === 'turntable').data.turntableStyle, playlist.style);
  assert.equal(createProfileAnswersFromStudioContent(styled).playlist.style, playlist.style);
  social = await saveStudioLink(temporaryRoot, 'studio-social-instagram', {
    title: 'Instagram',
    url: 'https://www.instagram.com/example',
    icon: 'instagram',
    group: 'social',
    order: 30,
    visible: false,
    layout: 'icon',
    style: 'normal',
    tags: [],
    body: '',
  });
  reorderedSocials = await saveStudioSocialOrder(temporaryRoot, {
    links: [
      { id: 'generated-social-github', order: 20 },
      { id: 'generated-social-email', order: 10 },
    ],
  });
  featured = await createStudioLink(temporaryRoot, {
    title: 'Portfolio',
    url: 'https://example.com/portfolio',
    icon: 'arrow',
    image: '/images/custom-icon.svg',
    group: 'featured',
    order: 90,
    visible: true,
    layout: 'card',
    style: 'normal',
    tags: ['Work'],
    body: 'Selected work.',
  });
  imageBlock = await createStudioImageBlock(temporaryRoot, {
    id: 'studio-photo',
    title: 'Studio photo',
    placement: 'before-links',
    order: 15,
    visible: true,
    image: '/images/projects.svg',
    imageAlt: 'Project illustration.',
    imageLayout: 'split-right',
    imageAspect: 'square',
    imagePosition: 'top-right',
    tags: ['Photo'],
    body: 'Image block copy.',
  });
  home = await saveHomeSettings(temporaryRoot, {
    homeOrder: ['links', 'about', 'turntable', 'fortune', 'notion'],
    homeVisibility: ['links', 'about', 'turntable'],
    aboutHeading: 'Profile',
    linksHeading: 'Explore',
  });
  turntable = await saveStudioBlock(temporaryRoot, 'turntable', {
    title: 'Now playing',
    playlist: 'https://youtube.com/playlist?list=PL1234567890abcdef&si=UHVN7ue5z4pT-Byi',
    continuousPlayback: false,
    body: 'Playlist description.',
  });
  const unchangedTurntablePath = path.join(temporaryRoot, 'src', 'content', 'blocks', 'turntable.md');
  await utimes(unchangedTurntablePath, fixedTimestamp, fixedTimestamp);
  const turntableTimestampBeforeNoOp = (await stat(unchangedTurntablePath)).mtimeMs;
  await saveHomeSettings(temporaryRoot, home);
  assert.equal((await stat(unchangedTurntablePath)).mtimeMs, turntableTimestampBeforeNoOp);
  about = await saveStudioSection(temporaryRoot, 'about', {
    title: 'About this person',
    slug: 'about',
    image: '/images/about.svg',
    order: 10,
    visible: true,
    layout: 'card',
    tags: ['Profile'],
    body: 'Updated card.',
  });
  visibleSocials = result.links.filter((item) => item.data.group === 'social' && item.data.visible);
  visibleFeatured = result.links.filter((item) => ['main', 'featured'].includes(item.data.group) && item.data.visible);
  visibleSections = result.sections.filter((item) => item.data.visible);
});

test('回答檔 schema 與選填身分欄位', async () => {
  assert.equal(result.profile.displayName, '你的名字');
  assert.equal(answersPreview.summary.displayName, '你的名字');
  assert.equal(answersPreview.answers.version, 1);
  const replaceRequiredIdentity = answersSchema.allOf[0].else.properties.identity.required;
  assert.equal(replaceRequiredIdentity.includes('displayName'), true);
  assert.equal(replaceRequiredIdentity.includes('bio'), false);
  assert.equal(replaceRequiredIdentity.includes('title'), false);
  assert.equal(replaceRequiredIdentity.includes('tagline'), false);
  assert.equal(answersSchema.properties.appearance.properties.mainColor.default, '#7A58A6');
  assert.ok(answersSchema.properties.identity.properties.displayName.type.includes('number'));
  assert.ok(answersSchema.properties.links.items.properties.title.type.includes('number'));
  assert.deepEqual(answersSchema.properties.links.items.properties.style.enum, ['primary', 'normal', 'subtle']);
  assert.ok(answersSchema.properties.sections.items.properties.description.type.includes('number'));
  assert.ok(answersSchema.properties.fortune.properties.fortunes.items.properties.message.type.includes('number'));
  assert.equal('minLength' in answersSchema.properties.identity.properties.title, false);
  assert.equal('minLength' in answersSchema.properties.identity.properties.bio, false);
  assert.equal(answersPreview.summary.socialCount, 2);
  assert.equal(answersPreview.summary.sectionCount, 2);
  assert.equal(answersPreview.summary.imageBlockCount, 1);
  assert.equal(answersPreview.summary.embedBlockCount, 1);
  assert.equal(answersSchema.properties.embedBlocks.items.properties.height.minimum, 320);
  assert.equal(answersSchema.properties.embedBlocks.items.properties.height.maximum, 1200);
  assert.equal(answersPreview.answers.identity.location, 'Taiwan');
  assert.ok(answersPreview.warnings.some((warning) => warning.includes('location')));
  assert.equal(minimalPreview.summary.socialCount, 0);
  assert.equal(minimalPreview.summary.playlistEnabled, false);
  assert.equal(minimalPreview.summary.title, '');
  assert.equal(minimalPreview.summary.taglineCount, 0);
  assert.equal(sensitiveRefusalPreview.summary.hasLocation, false);
  assert.equal(sensitiveRefusalPreview.summary.fortuneEnabled, false);
  assert.equal(lunaPreview.summary.displayName, 'Luna（測試人格）');
  assert.equal(lunaPreview.summary.taglineCount, 3);
  assert.equal(lunaPreview.summary.socialCount, 0);
  assert.equal(lunaPreview.summary.linkCount, 0);
  assert.equal(lunaPreview.summary.sectionCount, 2);
  assert.equal(lunaPreview.summary.imageBlockCount, 0);
  assert.equal(lunaPreview.summary.embedBlockCount, 0);
  assert.equal(lunaPreview.summary.playlistEnabled, false);
  assert.equal(lunaPreview.summary.fortuneEnabled, true);
  assert.deepEqual(lunaPreview.warnings, []);
  assert.throws(() => previewProfileAnswers(invalidUrlAnswers), /社群網址必須是 http\(s\)、mailto 或頁面錨點/);
  assert.equal(
    previewProfileAnswers({ ...lunaAnswers, identity: { ...lunaAnswers.identity, bio: '' } }).answers.identity.bio,
    '',
  );
  const { bio: _omittedBio, ...identityWithoutBio } = lunaAnswers.identity;
  const optionalBioRoot = path.join(temporaryRoot, 'optional-bio');
  await mkdir(path.join(optionalBioRoot, 'src'), { recursive: true });
  await cp(path.join(projectRoot, 'src', 'content'), path.join(optionalBioRoot, 'src', 'content'), { recursive: true });
  const optionalBioResult = await applyProfileAnswers(optionalBioRoot, {
    ...lunaAnswers,
    identity: identityWithoutBio,
  });
  assert.equal(optionalBioResult.profile.bio, '');
  const optionalIdentityRoot = path.join(temporaryRoot, 'optional-title-tagline');
  await mkdir(path.join(optionalIdentityRoot, 'src'), { recursive: true });
  await cp(path.join(projectRoot, 'src', 'content'), path.join(optionalIdentityRoot, 'src', 'content'), { recursive: true });
  const optionalIdentityResult = await applyProfileAnswers(optionalIdentityRoot, minimalAnswers);
  assert.equal(optionalIdentityResult.profile.title, undefined);
  assert.equal(optionalIdentityResult.profile.tagline, undefined);
  const optionalIdentityMarkdown = await readFile(path.join(optionalIdentityRoot, 'src', 'content', 'profile', 'main.md'), 'utf8');
  assert.doesNotMatch(optionalIdentityMarkdown, /^title:/m);
  assert.doesNotMatch(optionalIdentityMarkdown, /^tagline:/m);
});

test('遠端圖片來源與欄位驗證', async () => {
  const remoteImageUrl = 'https://cdn.jwander.net/codexpet/Justaway/spritesheet.webp';
  const remoteImageAnswers = {
    ...minimalAnswers,
    media: { avatar: remoteImageUrl, background: remoteImageUrl },
    sections: [{
      id: 'remote-image',
      title: 'Remote image',
      description: 'Public HTTPS image test.',
      image: remoteImageUrl,
      tags: [],
    }],
    imageBlocks: [{
      id: 'remote-story',
      title: 'Remote story',
      image: remoteImageUrl,
      imageAlt: 'Remote image test.',
      description: '',
      placement: 'after-sections',
      imageLayout: 'full',
      imageAspect: 'landscape',
      imagePosition: 'center',
      tags: [],
    }],
  };
  const validatedRemoteImages = validateProfileAnswers(remoteImageAnswers);
  assert.equal(validatedRemoteImages.media.avatar, remoteImageUrl);
  assert.equal(validatedRemoteImages.sections[0].image, remoteImageUrl);
  assert.equal(validatedRemoteImages.imageBlocks[0].image, remoteImageUrl);
  const remoteImageRoot = path.join(temporaryRoot, 'remote-images');
  await mkdir(path.join(remoteImageRoot, 'src'), { recursive: true });
  await cp(path.join(projectRoot, 'src', 'content'), path.join(remoteImageRoot, 'src', 'content'), { recursive: true });
  const remoteImageResult = await applyProfileAnswers(remoteImageRoot, remoteImageAnswers);
  assert.equal(remoteImageResult.profile.avatar, remoteImageUrl);
  assert.equal(remoteImageResult.profile.background, remoteImageUrl);
  assert.equal(remoteImageResult.sections.find((item) => item.data.image === remoteImageUrl)?.data.image, remoteImageUrl);
  assert.equal(remoteImageResult.blocks.find((item) => item.data.image === remoteImageUrl)?.data.image, remoteImageUrl);
  assert.throws(
    () => previewProfileAnswers({ ...lunaAnswers, socials: [{ service: 'github', title: 'GitHub', url: 'github.com/luna', icon: 'github' }] }),
    /社群網址必須是 http\(s\)、mailto 或頁面錨點/,
  );
  assert.throws(
    () => previewProfileAnswers({
      ...lunaAnswers,
      embedBlocks: [{ id: 'unsafe', title: 'Unsafe', url: 'javascript:alert(1)' }],
    }),
    /網頁內嵌網址必須是公開的 http\(s\) 網址/,
  );
  assert.equal('name' in result.profile, false);
  assert.ok(Number.isFinite(result.profile.fontScale) && result.profile.fontScale >= 0.9 && result.profile.fontScale <= 1.2);
  assert.ok(Number.isFinite(result.profile.smallTextScale) && result.profile.smallTextScale >= 0.9 && result.profile.smallTextScale <= 1.35);
  assert.equal(result.profile.bodyFont, 'noto-sans-tc');
  assert.equal(result.profile.displayFont, 'noto-serif-tc');
  assert.equal(result.profile.mainColor, '#7A58A6');
  assert.equal(answersPreview.summary.mainColor, '#7A58A6');
  assert.deepEqual(result.profile.homeOrder, ['about', 'links', 'turntable', 'fortune', 'notion']);
  assert.equal(visibleSocials.length, 2);
  assert.deepEqual(visibleFeatured.filter((item) => item.id.startsWith('generated-')).map((item) => item.id), ['generated-link-projects']);
  assert.deepEqual(visibleSections.map((item) => item.id), ['generated-about', 'generated-music']);
  assert.equal(result.blocks.find((item) => item.id === 'turntable')?.data.visible, false);
  assert.equal(result.blocks.find((item) => item.id === 'fortune')?.data.visible, true);
  assert.equal(result.blocks.find((item) => item.id === 'generated-embed-recent-updates')?.data.layout, 'embed');
  assert.equal(result.blocks.find((item) => item.id === 'generated-embed-recent-updates')?.data.embedMode, 'preview');
  assert.equal(result.blocks.find((item) => item.id === 'notion-embed')?.data.visible, false);
  assert.equal(result.profile.homeVisibility.includes('notion'), true);
  assert.equal(result.profile.homeVisibility.includes('turntable'), false);
  assert.equal(result.profile.homeVisibility.includes('fortune'), true);
  assert.equal(social.data.visible, false);
  assert.equal(social.data.icon, 'instagram');
  assert.deepEqual(reorderedSocials.map((item) => [item.id, item.data.order]), [
    ['generated-social-github', 20],
    ['generated-social-email', 10],
  ]);
  assert.equal(featured.data.group, 'featured');
  assert.equal(featured.data.image, '/images/custom-icon.svg');
  assert.equal(featured.body, 'Selected work.');
  assert.equal(imageBlock.data.layout, 'image');
  assert.equal(imageBlock.data.placement, 'before-links');
  assert.equal(imageBlock.data.imageLayout, 'split-right');
  assert.equal(imageBlock.data.imagePosition, 'top-right');
  assert.equal(imageBlock.body, 'Image block copy.');
  assert.deepEqual(home.homeVisibility, ['links', 'about', 'turntable']);
  assert.equal(home.aboutHeading, 'Profile');
  assert.equal(turntable.data.playlistId, 'PL1234567890abcdef');
  assert.equal(turntable.data.continuousPlayback, false);
  assert.equal(turntable.data.turntableStyle, 'silver-violet');
  assert.equal(about.body, 'Updated card.');
  assert.equal(extractYoutubePlaylistId('https://music.youtube.com/playlist?list=PLabcdefghij1234'), 'PLabcdefghij1234');
  assert.equal(
    extractYoutubePlaylistId('https://youtube.com/playlist?list=PLlaN88a7y2_oK0nKMjZSwdU_njxUYWykm&si=UHVN7ue5z4pT-Byi'),
    'PLlaN88a7y2_oK0nKMjZSwdU_njxUYWykm',
  );
  assert.equal(
    extractYoutubePlaylistId('https://youtu.be/abcdefghijk?si=share-token&list=PLabcdefghij1234'),
    'PLabcdefghij1234',
  );
  assert.throws(
    () => extractYoutubePlaylistId('https://example.com/playlist?list=PLabcdefghij1234'),
    /請貼上 YouTube 播放清單網址/,
  );
  assert.equal(
    validateProfileAnswers({
      ...minimalAnswers,
      playlist: {
        youtubePlaylistId: 'https://www.youtube.com/playlist?list=PLabcdefghij1234&si=share-token',
      },
    }).playlist.youtubePlaylistId,
    'PLabcdefghij1234',
  );
  assert.equal(isSafeProfileUrl('https://example.com'), true);
  assert.equal(isSafeProfileUrl('mailto:hello@example.com'), true);
  assert.equal(isSafeProfileUrl('https://'), false);
  assert.equal(isSafeProfileUrl('mailto:'), false);
  assert.equal(isSafeProfileUrl('java\nscript:alert(1)'), false);
  assert.equal(isSafeProfileUrl('javascript&colon;alert(1)'), false);
  assert.equal(isSafeProfileUrl('java&Tab;script&colon;alert(1)'), false);
  assert.equal(isSafeHttpUrl('https://exa mple.com'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeImagePath('/images/profile.svg'), true);
  assert.equal(isSafeImagePath('/images/../private.svg'), false);
  assert.equal(isSafeImagePath('https://tracker.example/pixel.png'), false);
  assert.equal(isSafeImageSource('/images/profile.svg'), true);
  assert.equal(isSafeImageSource('https://cdn.jwander.net/codexpet/Justaway/spritesheet.webp'), true);
  assert.equal(isSafeImageSource('http://cdn.example.com/avatar.webp'), false);
  assert.equal(isSafeImageSource('https://user:password@example.com/private.webp'), false);
  assert.equal(isSafeImageSource("https://example.com/a');color:red;/*"), false);
  assert.equal(isSafeImageSource('javascript:alert(1)'), false);
  assert.equal(isSafeMarkdownUrl('/notes/example'), true);
  assert.equal(isSafeMarkdownUrl('javascript:alert(1)'), false);
});

test('Markdown 內容安全外掛', async () => {
  const rawHtmlTree = { type: 'root', children: [{ type: 'html', value: '<script>alert(1)</script>' }] };
  enforceContentSafety(rawHtmlTree);
  assert.deepEqual(rawHtmlTree.children[0], { type: 'text', value: '<script>alert(1)</script>' });
  assert.throws(
    () => enforceContentSafety({ type: 'root', children: [{ type: 'link', url: 'data:text/html,unsafe', children: [] }] }),
    /Markdown URL uses a blocked or invalid protocol/,
  );
  const safetyPlugin = createContentSafetyMdastPlugin();
  const pluginHtmlNode = { type: 'html', value: '<img src=x onerror=alert(1)>' };
  let pluginReplacement;
  safetyPlugin.html(pluginHtmlNode, { replaceNode: (_node, replacement) => { pluginReplacement = replacement; } });
  assert.deepEqual(pluginReplacement, { type: 'text', value: '<img src=x onerror=alert(1)>' });
  assert.throws(
    () => safetyPlugin.link({ type: 'link', url: 'java&#x73;cript:alert(1)' }, {}),
    /Markdown URL uses a blocked or invalid protocol/,
  );

  assert.throws(
    () => validateProfileAnswers({ ...answers, unexpected: true }),
    /不支援的欄位.*unexpected/,
  );
  assert.throws(
    () => validateProfileAnswers({
      ...answers,
      identity: { ...answers.identity, tagline: ['Code', 'Code'] },
    }),
    /關鍵字不可重複/,
  );
  assert.throws(
    () => validateProfileAnswers({
      ...answers,
      links: Array.from({ length: 21 }, (_, index) => ({
        id: `link-${index}`,
        title: `Link ${index}`,
        url: 'https://example.com',
        description: 'Example',
      })),
    }),
    /精選連結數量不可超過 20/,
  );
  assert.throws(
    () => validateProfileAnswers({
      ...answers,
      sections: [{
        id: 'remote-image',
        title: 'Remote image',
        description: 'Example',
        image: 'http://tracker.example/pixel.png',
      }],
    }),
    /圖片來源必須是 .*公開 HTTPS 圖片網址/,
  );
  assert.throws(
    () => validateProfileAnswers({
      ...answers,
      socials: [{ service: 'github', url: 'https://github.com/example', icon: null }],
    }),
    /圖示名稱為必填欄位/,
  );
  assert.throws(
    () => validateProfileAnswers({ ...answers, $schema: null }),
    /\$schema 格式不正確/,
  );
  assert.throws(
    () => validateProfileAnswers({ ...answers, appearance: { ...answers.appearance, mainColor: 'purple' } }),
    /appearance\.mainColor必須是 3 或 6 碼十六進位色碼/,
  );
  assert.throws(
    () => validateProfileAnswers({
      ...answers,
      links: [{ ...answers.links[0], style: 'loud' }],
    }),
    /精選連結樣式包含不支援的值/,
  );
});

test('並行內容寫入不互相覆蓋', async () => {
  const concurrencyRoot = path.join(temporaryRoot, 'concurrency');
  await mkdir(path.join(concurrencyRoot, 'src'), { recursive: true });
  await cp(path.join(projectRoot, 'src', 'content'), path.join(concurrencyRoot, 'src', 'content'), { recursive: true });
  const concurrentContent = await loadStudioContent(concurrencyRoot);
  await Promise.all([
    saveStudioProfile(concurrencyRoot, {
      ...concurrentContent.profile,
      displayName: 'Mutex Test',
      title: 'Concurrent profile write',
      tagline: ['Mutex'],
      bio: 'Both writes must survive.',
    }),
    saveHomeSettings(concurrencyRoot, {
      homeOrder: ['about', 'links', 'turntable', 'fortune', 'notion'],
      homeVisibility: ['about', 'links'],
      aboutHeading: 'Concurrent About',
      linksHeading: 'Concurrent Links',
    }),
  ]);
  const concurrentResult = await loadStudioContent(concurrencyRoot);
  assert.equal(concurrentResult.profile.displayName, 'Mutex Test');
  assert.equal(concurrentResult.profile.aboutHeading, 'Concurrent About');
  assert.deepEqual(concurrentResult.profile.homeVisibility, ['about', 'links']);
});

test('籤桶修訂、衝突與復原', async () => {
  const originalBucket = await loadFortuneBucket(temporaryRoot);
  const concurrentFortuneWrites = await Promise.allSettled([
    saveFortuneBucket(temporaryRoot, {
      fortunes: originalBucket.fortunes.map((fortune, index) => ({
        ...fortune,
        note: index === 0 ? 'First concurrent update.' : fortune.note,
      })),
      expectedRevision: originalBucket.revision,
    }),
    saveFortuneBucket(temporaryRoot, {
      fortunes: originalBucket.fortunes.map((fortune, index) => ({
        ...fortune,
        note: index === 0 ? 'Second concurrent update.' : fortune.note,
      })),
      expectedRevision: originalBucket.revision,
    }),
  ]);
  assert.equal(concurrentFortuneWrites.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(concurrentFortuneWrites.filter(({ status }) => status === 'rejected').length, 1);
  assert.ok(concurrentFortuneWrites.find(({ status }) => status === 'rejected')?.reason instanceof FortuneConflictError);
  const concurrentFortuneBucket = await loadFortuneBucket(temporaryRoot);
  const sevenGradeBucket = validateFortuneBucket(FORTUNE_GRADES.map((grade, index) => ({
    id: `grade-${index + 1}`,
    grade,
    category: 'blessing',
    message: `${grade}測試籤。`,
    visible: true,
  })));
  assert.deepEqual(sevenGradeBucket.map((fortune) => fortune.grade), FORTUNE_GRADES);
  const addedFortune = {
    id: 'studio-contract',
    grade: '小吉',
    category: 'joke',
    message: 'Studio 籤桶測試。',
    note: '只存在暫存測試目錄。',
    visible: true,
  };
  const savedBucket = await saveFortuneBucket(temporaryRoot, {
    fortunes: [...concurrentFortuneBucket.fortunes, addedFortune],
    expectedRevision: concurrentFortuneBucket.revision,
  });
  assert.equal(savedBucket.fortunes.at(-1)?.id, 'studio-contract');
  assert.equal(savedBucket.summary.total, concurrentFortuneBucket.summary.total + 1);
  await assert.rejects(
    saveFortuneBucket(temporaryRoot, { fortunes: savedBucket.fortunes, expectedRevision: concurrentFortuneBucket.revision }),
    (error) => error instanceof FortuneConflictError && error.status === 409,
  );
  await assert.rejects(
    saveFortuneBucket(temporaryRoot, {
      fortunes: savedBucket.fortunes.map((fortune) => ({ ...fortune, visible: false })),
      expectedRevision: savedBucket.revision,
    }),
    /至少需要一張啟用中的籤/,
  );
  const restoredBucket = await restoreFortuneBucket(temporaryRoot, { expectedRevision: savedBucket.revision });
  assert.equal(restoredBucket.fortunes.some((fortune) => fortune.id === 'studio-contract'), false);
  assert.equal(restoredBucket.summary.total, originalBucket.summary.total);
});

test('籤詩專案交易、無變更與回滾', async () => {
  const fortuneProjectRoot = await createProjectCopy('fortune-transaction');
  const bucketPath = path.join(fortuneProjectRoot, 'src/content/fortunes.json');
  const blockPath = path.join(fortuneProjectRoot, 'src/content/blocks/fortune.md');
  const backupPath = path.join(fortuneProjectRoot, '.studio-backups/fortunes-latest.json');
  const originalBlock = parseMarkdown(await readFile(blockPath, 'utf8'));
  originalBlock.data.order = 77;
  originalBlock.data.tags = ['keep-me'];
  await atomicWriteText(blockPath, stringifyMarkdown(originalBlock.data, originalBlock.body));
  const beforeBucket = await readFile(bucketPath);
  const beforeBlock = await readFile(blockPath);
  const profilePath = path.join(fortuneProjectRoot, 'src/content/profile/main.md');
  const beforeProfile = await readFile(profilePath);
  const initialBucket = await loadFortuneBucket(fortuneProjectRoot);
  const fortunePayload = {
    expectedRevision: initialBucket.revision,
    fortunes: initialBucket.fortunes.map((fortune, index) => ({ ...fortune, note: index === 0 ? 'Transaction test.' : fortune.note })),
    block: { title: '一起儲存', body: '新的說明', visible: false },
  };
  await assert.rejects(
    saveFortuneProject(fortuneProjectRoot, { ...fortunePayload, block: { title: 'x'.repeat(81) } }),
    /板塊標題/,
  );
  assert.deepEqual(await readFile(bucketPath), beforeBucket, 'invalid metadata must not save the bucket');
  assert.deepEqual(await readFile(blockPath), beforeBlock);
  await assert.rejects(readFile(backupPath), { code: 'ENOENT' });
  const savedFortuneProject = await saveFortuneProject(fortuneProjectRoot, fortunePayload);
  assert.equal(savedFortuneProject.block.data.title, '一起儲存');
  assert.equal(savedFortuneProject.block.body, '新的說明');
  assert.equal(savedFortuneProject.block.data.visible, false);
  assert.equal(savedFortuneProject.block.data.order, 77);
  assert.deepEqual(savedFortuneProject.block.data.tags, ['keep-me']);
  assert.deepEqual(await readFile(backupPath), beforeBucket);
  assert.deepEqual(await readFile(profilePath), beforeProfile, 'fortune save must not rewrite other profile content');

  const fortuneFiles = [blockPath, bucketPath, backupPath];
  const fixedTime = new Date('2020-01-01T00:00:00Z');
  for (const file of fortuneFiles) await utimes(file, fixedTime, fixedTime);
  const mtimes = await Promise.all(fortuneFiles.map(async (file) => (await stat(file)).mtimeMs));
  await saveFortuneProject(fortuneProjectRoot, { ...fortunePayload, expectedRevision: savedFortuneProject.revision });
  assert.deepEqual(await Promise.all(fortuneFiles.map(async (file) => (await stat(file)).mtimeMs)), mtimes, 'no-op save must preserve content and backup mtimes');

  const concurrentProjectWrites = await Promise.allSettled(['first', 'second'].map((note) => saveFortuneProject(fortuneProjectRoot, {
    ...fortunePayload,
    expectedRevision: savedFortuneProject.revision,
    fortunes: fortunePayload.fortunes.map((fortune, index) => ({ ...fortune, note: index === 0 ? note : fortune.note })),
  })));
  assert.equal(concurrentProjectWrites.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.ok(concurrentProjectWrites.find(({ status }) => status === 'rejected')?.reason instanceof FortuneConflictError);

  const rollbackBucket = await loadFortuneBucket(fortuneProjectRoot);
  const rollbackSources = await Promise.all(fortuneFiles.map((file) => readFile(file)));
  const rollbackPayload = {
    ...fortunePayload,
    expectedRevision: rollbackBucket.revision,
    fortunes: rollbackBucket.fortunes.map((fortune, index) => ({ ...fortune, note: index === 0 ? 'Rollback test.' : fortune.note })),
    block: { ...fortunePayload.block, title: '不能留下部分儲存' },
  };
  for (const failedPath of [bucketPath, backupPath]) {
    const originalRename = fs.rename;
    let injected = false;
    fs.rename = async (from, to) => {
      if (!injected && to === failedPath) {
        injected = true;
        throw Object.assign(new Error('Injected fortune write failure'), { code: 'EIO' });
      }
      return originalRename(from, to);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(saveFortuneProject(fortuneProjectRoot, rollbackPayload), /Injected fortune write failure/);
      assert.ok(injected, 'failure must occur during the real project commit');
    } finally {
      fs.rename = originalRename;
      syncBuiltinESMExports();
    }
    assert.deepEqual(await Promise.all(fortuneFiles.map((file) => readFile(file))), rollbackSources, 'failed transaction must restore block, bucket and backup');
  }
  await saveFortuneProject(fortuneProjectRoot, rollbackPayload);
  assert.deepEqual(await readFile(profilePath), beforeProfile);
});

test('設定 ZIP 往返與大小限制', async () => {
  const packageBytes = createSettingsZip([
    { name: 'profile.answers.json', data: new TextEncoder().encode(serializedCurrentAnswers) },
    { name: 'images/avatar.png', data: new Uint8Array([1, 2, 3, 4]) },
  ]);
  const packageEntries = readSettingsZip(packageBytes);
  assert.equal(new TextDecoder().decode(packageEntries.get('profile.answers.json')), serializedCurrentAnswers);
  assert.deepEqual([...packageEntries.get('images/avatar.png')], [1, 2, 3, 4]);
  assert.equal(exportedCurrentAnswers.media.avatar, currentStudioContent.profile.avatar ?? '/images/avatar.svg');
  assert.equal(exportedCurrentAnswers.media.background, currentStudioContent.profile.background ?? '/images/background.svg');

  const zipFiles = (count) => Array.from({ length: count }, (_, index) => ({ name: `file-${index}.txt`, data: new Uint8Array() }));
  const exportFiles = [
    { name: 'profile.answers.json', data: new TextEncoder().encode(serializedCurrentAnswers) },
    { name: 'images/avatar.png', size: 4 },
  ];
  assert.doesNotThrow(() => validateSettingsPackageExport(exportFiles));
  assert.throws(() => validateSettingsPackageExport(Array.from({ length: 9 }, (_, index) => ({ name: `images/${index}.png`, size: 5 * 1024 * 1024 }))), /40 MB/);
  assert.throws(() => validateSettingsPackageExport([{ name: 'profile.answers.json', size: SETTINGS_PACKAGE_LIMITS.answersBytes + 1 }]), /2 MB/);
  assert.throws(() => validateSettingsPackageExport(zipFiles(129)), /128/);
  assert.equal(readSettingsZip(createSettingsZip(zipFiles(SETTINGS_PACKAGE_LIMITS.entries))).size, 128);
  assert.throws(() => readSettingsZip(createSettingsZip(zipFiles(129))), /128/);
  assert.throws(() => readSettingsZip(createSettingsZip([{ name: 'same.txt', data: new Uint8Array() }, { name: 'same.txt', data: new Uint8Array() }])), /重複檔名/);
  assert.throws(() => readSettingsZip(createSettingsZip([{ name: '../unsafe', data: new Uint8Array() }])), /不安全/);
  assert.throws(() => readSettingsZip(createSettingsZip([{ name: 'x'.repeat(513), data: new Uint8Array() }])), /512/);
  assert.throws(() => readSettingsZip(createSettingsZip(zipFiles(100).map((file) => ({ ...file, name: `${file.name}${'x'.repeat(400)}` })))), /64 KB/);
  assert.throws(() => readSettingsZip(createSettingsZip([{ name: 'profile.answers.json', data: new Uint8Array(SETTINGS_PACKAGE_LIMITS.answersBytes + 1) }])), /2 MB/);
  assert.throws(() => readSettingsZip(createSettingsZip(zipFiles(65).map((file) => ({ ...file, name: `${file.name}.png`.replace('file-', 'images/') })))), /64 張/);
  assert.throws(() => readSettingsZip(createSettingsZip(Array.from({ length: 9 }, (_, index) => ({ name: `images/${index}.png`, data: new Uint8Array(5 * 1024 * 1024) })))), /40 MB/);
  const corruptPackage = packageBytes.slice();
  corruptPackage[30 + 'profile.answers.json'.length] ^= 1;
  assert.throws(() => readSettingsZip(corruptPackage), /校驗失敗/);
  assert.throws(() => readSettingsZip(packageBytes.slice(0, -1)), /不完整/);
  const inconsistentDirectory = packageBytes.slice();
  new DataView(inconsistentDirectory.buffer).setUint32(inconsistentDirectory.length - 6, 1, true);
  assert.throws(() => readSettingsZip(inconsistentDirectory), /不完整|不一致/);
});

test('行內嵌入拒絕本機與私人網路位址', async () => {
  const blockedEmbeds = [
    'http://localhost:4322/', 'http://sub.localhost./', 'http://127.0.0.1/', 'http://127.1/',
    'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://%6cocalhost/',
    'http://10.0.0.1/', 'http://172.31.0.1/', 'http://192.168.1.1/', 'http://100.64.0.1/',
    'http://169.254.169.254/', 'http://0.0.0.0/', 'http://224.0.0.1/', 'http://198.18.0.1/',
    'http://[::1]/', 'http://[0:0:0:0:0:0:0:1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[fc00::1]/', 'http://[fe80::1]/', 'http://[2001:db8::1]/', 'http://printer/',
    'http://router.local/', 'http://router.home.arpa/', 'https://user:pass@example.com/',
  ];
  for (const url of blockedEmbeds) {
    assert.equal(isSafeInlineEmbedUrl(url), false, url);
    const embed = { id: 'restricted', title: 'Restricted', url, embedMode: 'inline' };
    assert.throws(() => validateProfileAnswers({ ...exportedCurrentAnswers, embedBlocks: [embed] }), /本機、私人網路/);
    assert.equal(validateProfileAnswers({ ...exportedCurrentAnswers, embedBlocks: [{ ...embed, embedMode: 'preview' }] }).embedBlocks[0].url, url);
  }
  for (const url of ['https://example.com/', 'https://www.youtube.com/embed/vfQvkPAjmws', 'http://8.8.8.8/', 'https://[2606:4700:4700::1111]/']) {
    assert.equal(isSafeInlineEmbedUrl(url), true, url);
  }
});

test('本機 adapter 請求驗證', async () => {
  const testCapability = 'a'.repeat(64);
  const localPreviewRequest = {
    method: 'POST',
    headers: { host: 'localhost:4322', origin: 'http://localhost:4321', 'content-type': 'application/json', authorization: `Bearer ${testCapability}` },
  };
  assert.doesNotThrow(() => validateStudioRequest(localPreviewRequest, 4322, 4321, testCapability));
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    for (const authorization of ['', `Bearer ${'b'.repeat(64)}`, `Bearer ${'a'.repeat(63)}`]) {
      assert.throws(() => validateStudioRequest({ ...localPreviewRequest, method, headers: { ...localPreviewRequest.headers, authorization } }, 4322, 4321, testCapability), (error) => error instanceof StudioRequestError && error.status === 401);
    }
    assert.doesNotThrow(() => validateStudioRequest({ ...localPreviewRequest, method }, 4322, 4321, testCapability));
  }
  assert.throws(() => validateStudioRequest(localPreviewRequest, 4322, 4321, 'b'.repeat(64)), (error) => error instanceof StudioRequestError && error.status === 401);
  assert.doesNotThrow(() => validateStudioRequest({ ...localPreviewRequest, method: 'OPTIONS', headers: { host: 'localhost:4322', origin: 'http://localhost:4321' } }, 4322, 4321, testCapability));
  assert.throws(
    () => validateStudioRequest({ ...localPreviewRequest, headers: { ...localPreviewRequest.headers, origin: 'https://attacker.example' } }, 4322, 4321, testCapability),
    (error) => error instanceof StudioRequestError && error.status === 403,
  );
  for (const origin of ['https://www.youtube.com', 'null']) {
    assert.throws(
      () => validateStudioRequest({ ...localPreviewRequest, headers: { ...localPreviewRequest.headers, origin } }, 4322, 4321, testCapability),
      (error) => error instanceof StudioRequestError && error.status === 403,
    );
  }
});

test('本機 adapter 只回傳驗證訊息，內部錯誤不外洩細節', () => {
  assert.deepEqual(studioErrorResponse(new Error('顯示名稱為必填欄位。')), { status: 400, message: '顯示名稱為必填欄位。', internal: false });
  assert.deepEqual(studioErrorResponse(new StudioRequestError(403, '拒絕')), { status: 403, message: '拒絕', internal: false });
  assert.equal(studioErrorResponse(new FortuneConflictError()).status, 409);
  const privatePath = 'C:\Users\someone\project\src\content\profile\main.md';
  const internalErrors = [
    Object.assign(new Error(`ENOENT: no such file or directory, open '${privatePath}'`), { code: 'ENOENT' }),
    new TypeError(`Cannot read properties of undefined (reading '${privatePath}')`),
    new AggregateError([new Error(privatePath)], privatePath),
    new Error(''),
    privatePath,
    null,
  ];
  for (const error of internalErrors) {
    const response = studioErrorResponse(error);
    assert.equal(response.status, 500);
    assert.equal(response.internal, true);
    assert.ok(!response.message.includes('someone'), String(error));
  }
});

test('內嵌 iframe 一律套用不含頂層導覽的 sandbox', () => {
  for (const provider of ['website', 'notion', 'youtube', undefined]) {
    const { sandbox, allow } = embedFramePolicy(provider);
    const tokens = sandbox.split(' ');
    assert.ok(tokens.includes('allow-scripts') && tokens.includes('allow-same-origin'), provider);
    for (const blocked of ['allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-modals', 'allow-downloads', 'allow-pointer-lock']) {
      assert.ok(!tokens.includes(blocked), `${provider} ${blocked}`);
    }
    assert.ok(!allow.includes('clipboard'), provider);
    assert.ok(allow.includes('fullscreen'), provider);
  }
  assert.ok(embedFramePolicy('youtube').allow.includes('autoplay'));
  assert.ok(!embedFramePolicy('website').allow.includes('autoplay'));
});

test('共用視圖跳脫文字與屬性，只有圖示目錄可輸出原始標記', () => {
  const views = createProfileViews({ arrow: '<path d="ARROW"/>', code: '<path d="CODE"/>' });
  const hostile = '"><img src=x onerror=alert(1)><script>alert(1)</script>&';
  const card = viewToHtml(views.linkCard({ title: hostile, url: 'https://example.com/?a=1&b="2"', style: hostile, icon: hostile, tags: [hostile], body: slot('body') }));
  const parsedCard = fromHtml(card, { fragment: true });
  const elements = [];
  const collect = (node) => { if (node.type === 'element') elements.push(node); node.children?.forEach(collect); };
  collect(parsedCard);
  assert.deepEqual([...new Set(elements.map((node) => node.tagName))].sort(), ['a', 'path', 'small', 'span', 'strong', 'svg']);
  assert.ok(elements.every((node) => Object.keys(node.properties).every((name) => !/^on/i.test(name))));
  assert.equal(elements[0].properties.href, 'https://example.com/?a=1&b="2"');
  assert.deepEqual(elements[0].properties.className, ['link-card', 'is-normal']);
  assert.ok(card.includes('<path d="ARROW"/>'), 'unknown icon names fall back to the arrow');
  assert.ok(card.includes('<!--profile-slot:body-->'));
  for (const name of ['constructor', '__proto__', 'toString']) assert.ok(viewToHtml(views.icon(name)).includes('ARROW'), name);
  assert.ok(viewToHtml(views.icon('code')).includes('CODE'));

  for (const url of ['javascript:alert(1)', 'data:text/html,x', ' JAVASCRIPT:alert(1)', '//evil.example']) {
    assert.match(viewToHtml(views.linkCard({ title: 't', url })), /^<a class="link-card is-normal" href="#">/, url);
    assert.match(viewToHtml(views.socials([{ title: 't', url, icon: 'code' }])), /<a href="#"/, url);
  }
  assert.match(viewToHtml(views.linkCard({ title: 't', url: 'https://example.com/' })), /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(viewToHtml(views.linkCard({ title: 't', url: '#about-heading' })), /target=/);

  const header = (backgroundUrl) => viewToHtml(views.profileHeader({ displayName: '名字', tagline: [], backgroundUrl, avatarUrl: '' }));
  assert.match(header('/images/background.svg'), /style="--cover-image: url\('\/images\/background\.svg'\)"/);
  for (const url of ["x'); background: url('https://evil.example", 'a b', 'a)b', 'a\\b', 'a\bb']) assert.doesNotMatch(header(url), /style=/, url);
  assert.match(header(''), /<span class="avatar avatar-fallback">名字<\/span>/);

  assert.throws(() => viewToHtml(h('div onclick=x', {})), /Invalid view tag/);
  assert.throws(() => viewToHtml(h('div', { 'on click': 'x' })), /Invalid view attribute/);
  assert.throws(() => viewToHtml(slot('x-->')), /Invalid view slot/);
  assert.throws(() => viewToHtml({ dom: {} }), /browser/);
  assert.equal(viewToHtml(h('p', { hidden: true, title: undefined, 'data-x': false }, 'a', null, false, ['b', [0]])), '<p hidden>ab0</p>');
  assert.equal(viewToHtml(h('img', { src: '/a.png', alt: '' })), '<img src="/a.png" alt="">');
});

test('共用視圖的內嵌區塊套用 sandbox 並在不安全時降級為連結', () => {
  const views = createProfileViews({ arrow: '' });
  const block = (embed) => viewToHtml(views.customBlock({ id: 'generated-embed-x', layout: 'embed', title: '內嵌', embed, tags: ['a'] }));
  const inline = block({ url: 'https://example.com/page', provider: 'website', mode: 'inline', height: 480 });
  assert.match(inline, /<section class="content-section custom-block custom-block--embed" aria-labelledby="block-generated-embed-x"><h2 id="block-generated-embed-x">內嵌<\/h2>/);
  assert.match(inline, /<iframe sandbox="[^"]*" src="https:\/\/example\.com\/page" title="內嵌" height="480" loading="lazy"/);
  assert.doesNotMatch(inline, /allow-top-navigation|clipboard/);
  assert.match(inline, /allowfullscreen><\/iframe>/);
  for (const url of ['http://127.0.0.1:8080/', 'http://192.168.1.1/', 'https://user:pass@example.com/', 'http://localhost/']) {
    const guarded = block({ url, provider: 'website', mode: 'inline' });
    assert.doesNotMatch(guarded, /<iframe/, url);
    assert.match(guarded, /class="custom-block__embed-preview"/, url);
  }
  const unsafe = block({ url: 'javascript:alert(1)', provider: 'website', mode: 'preview' });
  assert.match(unsafe, /class="custom-block__embed-preview" href="#"/);
  assert.match(block({ url: 'https://www.notion.so/x', provider: 'notion', mode: 'preview' }), /aria-label="在 Notion 開啟：內嵌"/);
  const image = viewToHtml(views.customBlock({ id: 'i', layout: 'image', title: '圖', image: { url: '/images/a.png', alt: '"alt"', layout: 'split-left', aspect: 'square', position: 'top-left' } }));
  assert.match(image, /class="custom-block__body image-block--split-left image-block--square" style="--image-position: top left;"/);
  assert.match(image, /<img src="\/images\/a\.png" alt="&quot;alt&quot;" loading="lazy">/);
});

test('首頁板塊排序與錨點退回規則由共用函式決定', () => {
  const blocks = [
    { placement: 'before-links', view: 'B1' },
    { placement: 'after-sections', view: 'A1' },
    { placement: 'between-links-sections', view: 'M1' },
    { placement: 'before-links', view: 'B2' },
  ];
  const parts = { about: 'about', turntable: ['t1', 't2'], links: 'links', fortune: false, notion: [] };
  assert.deepEqual(
    arrangeHome({ sections: ['about', 'turntable', 'links', 'fortune', 'notion'], parts, blocks }),
    ['about', 'A1', 't1', 't2', 'B1', 'B2', 'links', 'M1'],
  );
  assert.deepEqual(arrangeHome({ sections: ['links', 'about'], parts, blocks }), ['B1', 'B2', 'links', 'M1', 'about', 'A1']);
  assert.deepEqual(arrangeHome({ sections: ['turntable'], parts, blocks }), ['t1', 't2', 'B1', 'A1', 'M1', 'B2']);
  assert.deepEqual(arrangeHome({ sections: ['about', 'unknown'], parts: { about: null }, blocks }), ['A1', 'B1', 'M1', 'B2']);
});

test('原始碼接線契約', async () => {
  const [onlineStudioPage, renderer, previewBridge, studioServerSource, fortuneStudioPage, fortuneStudioApp] = await Promise.all([
    readFile(path.join(projectRoot, 'src', 'pages', 'studio.astro'), 'utf8'),
    readFile(path.join(projectRoot, 'src', 'scripts', 'profile-renderer.js'), 'utf8'),
    readFile(path.join(projectRoot, 'src', 'scripts', 'profile-preview-bridge.js'), 'utf8'),
    readFile(path.join(projectRoot, 'scripts', 'studio-server.mjs'), 'utf8'),
    readFile(path.join(projectRoot, 'src', 'pages', 'studio', 'fortune-poem.astro'), 'utf8'),
    readFile(path.join(projectRoot, 'src', 'scripts', 'fortune-studio.js'), 'utf8'),
  ]);
  assert.match(onlineStudioPage, /id="tab-features"[\s\S]*其它功能/);
  assert.match(onlineStudioPage, /id="random-main-color"[^>]*>沒想法？抽！/);
  assert.match(onlineStudioPage, /id="save-project"[^>]*hidden/);
  assert.match(onlineStudioPage, /id="ai-answers-json"/);
  assert.ok(studioServerSource.includes("url.pathname === '/api/project/plan'"));
  assert.ok(studioServerSource.includes("url.pathname === '/api/project/apply'"));
  assert.ok(renderer.includes('views.socials(answers.socials || [])'));
  assert.ok(previewBridge.includes("event.data?.type !== 'profile-studio:render'"));
  assert.ok(studioServerSource.includes("'Access-Control-Allow-Origin'"));
  assert.ok(onlineStudioPage.includes('studioApiUrl(import.meta.env.DEV, runtime.process.env)'));
  assert.ok(fortuneStudioPage.includes('studioApiUrl(import.meta.env.DEV, runtime.process.env)'));
  assert.ok(studioServerSource.includes("Location: `http://localhost:${previewPort}/studio/`"));
  assert.ok(fortuneStudioApp.includes("draftStore.save(state)"));
  assert.ok(studioServerSource.includes('saveFortuneProject(projectRoot, await readJson(request))'));
});
