import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { displayName, parseChangelog, releaseStatus } from './changelog';
import type { Release } from './changelog';

const fixture = readFileSync(new URL('./fixtures/changelog-1d5f34e.md', import.meta.url), 'utf8');
const releases = parseChangelog(fixture);

const find = (pkg: string, version: string): Release | undefined =>
  releases.find((r) => (r.npmName ?? r.package) === pkg && r.version === version);

describe('parseChangelog on CHANGELOG.md at 1d5f34e', () => {
  it('starts with Core 0.95.0 and its ticket', () => {
    expect(releases[0]).toMatchObject({
      package: 'Core',
      npmName: '@fieldnotes/core',
      version: '0.95.0',
      title: 'embedded boards',
      tickets: ['A11'],
    });
    expect(releases[0]?.date).toBeUndefined();
    expect(releases[0]?.bodyMarkdown).toMatch(/^\*\*Added\*\*\n\n- `ViewportOptions\.embedded`/);
  });

  it('parses a release heading with no title', () => {
    expect(find('@fieldnotes/sync-redis', '0.14.1')).toMatchObject({
      package: 'Sync Redis',
      title: undefined,
      tickets: [],
    });
  });

  it('gives every ticket of a heading with several', () => {
    expect(find('@fieldnotes/core', '0.91.0')).toMatchObject({
      title: "interactive surface, render slots, renderMode 'dom'",
      tickets: ['F4', 'F5', 'C20'],
    });
  });

  it('keeps words that share the parentheses with a ticket', () => {
    expect(find('@fieldnotes/sync', '0.27.0')).toMatchObject({
      title: 'sync hygiene (first slice)',
      tickets: ['F8'],
    });
  });

  it('reads the releases of a dated section with its date', () => {
    const start = releases.findIndex((r) => r.package === 'Core' && r.version === '0.91.0');

    expect(releases.slice(start, start + 3).map((r) => [r.package, r.version, r.date])).toEqual([
      ['Core', '0.91.0', '2026-10-18'],
      ['VTT', '0.14.0', '2026-10-18'],
      ['Core', '0.90.0', '2026-10-18'],
    ]);
    expect(find('@fieldnotes/vtt', '0.14.0')?.bodyMarkdown).toMatch(
      /^\*\*Added\*\*\n\n- `RemoteMeasureOverlayHost`/,
    );
  });

  it('treats other H3s as body text, never as releases', () => {
    expect(
      releases.some((r) => r.package.includes('purity') || r.title === 'Package versions'),
    ).toBe(false);
    expect(find('@fieldnotes/vtt', '0.12.0')?.bodyMarkdown).toContain('### Package versions');
  });

  it('reads a package-named dated H2', () => {
    expect(find('@fieldnotes/sync-redis', '0.11.0')).toMatchObject({
      package: '@fieldnotes/sync-redis',
      date: '2026-09-12',
      tickets: [],
    });
    expect(find('@fieldnotes/sync-redis', '0.11.0')?.bodyMarkdown).toMatch(
      /^### Fixed\n\n- Redis fog/,
    );
  });

  it('gives each package of a multi-package H2 the shared body', () => {
    const server = find('@fieldnotes/sync-server', '0.10.1');
    const redis = find('@fieldnotes/sync-redis', '0.3.2');

    expect(server?.date).toBe('2026-08-01');
    expect(redis?.date).toBe('2026-08-01');
    expect(server?.bodyMarkdown).toMatch(/^### Fixed\n\n- Durable mutation fan-out/);
    expect(redis?.bodyMarkdown).toBe(server?.bodyMarkdown);
  });

  it('reads a [react x.y.z] H2 as a React release', () => {
    expect(find('@fieldnotes/react', '0.7.0')).toMatchObject({
      package: 'React',
      date: '2026-06-25',
    });
  });

  it('gives a dated version its preamble and still reads the release H3s after it', () => {
    const core = find('@fieldnotes/core', '0.85.0');

    expect(core?.date).toBe('2026-09-21');
    expect(core?.bodyMarkdown).toMatch(/^### Core purity pass \(F6\)\n\n\*\*Breaking changes/);
    expect(core?.bodyMarkdown).not.toContain('VTT extraction');
    expect(find('@fieldnotes/vtt', '0.12.0')).toMatchObject({
      title: 'VTT extraction and purity pass',
      date: '2026-09-21',
    });
  });

  it('skips an undated H2 and its content', () => {
    expect(releases.some((r) => r.bodyMarkdown.includes('examples/live-play'))).toBe(false);
    expect(find('@fieldnotes/core', '0.53.0')?.bodyMarkdown).not.toContain('Examples');
  });

  it('reads a backticked package name in a release H3', () => {
    expect(find('@fieldnotes/react', '0.14.0')).toMatchObject({
      package: '@fieldnotes/react',
      date: '2026-10-18',
    });
    expect(find('@fieldnotes/react', '0.14.0')?.bodyMarkdown).toContain('### Docs');
  });

  it('gives every release a version and no package-version pair twice', () => {
    const keys = releases.map((r) => `${r.npmName ?? r.package} ${r.version}`);

    expect(releases.every((r) => /^\d+\.\d+\.\d+$/.test(r.version))).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(releases.every((r) => r.npmName !== undefined)).toBe(true);
  });
});

describe('parseChangelog', () => {
  it('skips H3s under [Unreleased] before the first release', () => {
    const releases = parseChangelog(
      '## [Unreleased]\n\n### Website — new site\n\nNotes.\n\n### Core 0.97.0 — selection colour (A2)\n\nBody.\n',
    );

    expect(releases).toEqual([
      {
        package: 'Core',
        npmName: '@fieldnotes/core',
        version: '0.97.0',
        title: 'selection colour',
        tickets: ['A2'],
        bodyMarkdown: 'Body.',
      },
    ]);
  });

  it('reads releases under "Released, 0.92.0 onwards" and keeps its paragraph out of every body', () => {
    const releases = parseChangelog(
      '## Released, 0.92.0 onwards\n\nEntries are added on merge.\n\n### Website — new site\n\nNotes.\n\n### Core 0.97.0 — selection colour (A2)\n\nBody.\n',
    );

    expect(releases).toEqual([
      {
        package: 'Core',
        npmName: '@fieldnotes/core',
        version: '0.97.0',
        title: 'selection colour',
        tickets: ['A2'],
        bodyMarkdown: 'Body.',
      },
    ]);
  });

  it('skips release-shaped H3s under an undated H2', () => {
    expect(parseChangelog('## Examples\n\n### Core 1.0.0 — not a release\n\nText.\n')).toEqual([]);
  });

  it('throws on an entry it cannot read in a dated H2', () => {
    expect(() => parseChangelog('## [website 1.0.0] — 2026-10-20\n')).toThrow(
      'CHANGELOG.md: unrecognised entry "website 1.0.0"',
    );
  });
});

describe('parseChangelog on the current CHANGELOG.md', () => {
  const current = parseChangelog(
    readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8'),
  );
  const release = (npmName: string, version: string): Release | undefined =>
    current.find((r) => r.npmName === npmName && r.version === version);

  it.each([
    ['@fieldnotes/core', '0.97.0', 'selection colour', ['A2']],
    ['@fieldnotes/core', '0.96.0', 'viewport sources', ['A12']],
    ['@fieldnotes/react', '0.14.1', undefined, []],
    ['@fieldnotes/vue', '0.1.0', undefined, []],
    ['@fieldnotes/svelte', '0.1.0', undefined, []],
    ['@fieldnotes/angular', '0.1.0', undefined, []],
    ['@fieldnotes/core', '0.95.0', 'embedded boards', ['A11']],
  ])('reads %s %s with its title and tickets', (npmName, version, title, tickets) => {
    expect(release(npmName, version)).toMatchObject({ npmName, version, title, tickets });
  });

  it('lists UI releases under @fieldnotes/ui', () => {
    expect(release('@fieldnotes/ui', '0.1.0')).toMatchObject({
      package: 'UI',
      npmName: '@fieldnotes/ui',
    });
  });

  it('lists each package version once', () => {
    const keys = current.map((r) => `${r.npmName ?? r.package}@${r.version}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps the elements-under-fog, fog write guard, read-filtering, theming, SVG/PDF, clipboard and fog-capability releases first, in package order, and unique', () => {
    const themingCore = release('@fieldnotes/core', '0.110.0');
    const themingReact = release('@fieldnotes/react', '0.17.0');
    const themingVue = release('@fieldnotes/vue', '0.2.0');
    const themingSvelte = release('@fieldnotes/svelte', '0.2.0');
    const themingAngular = release('@fieldnotes/angular', '0.2.0');
    const themingVtt = release('@fieldnotes/vtt', '0.18.0');
    const svgCore = release('@fieldnotes/core', '0.109.0');
    const pdfReact = release('@fieldnotes/react', '0.16.0');
    const clipboardCore = release('@fieldnotes/core', '0.108.0');
    const clipboardSync = release('@fieldnotes/sync', '0.30.4');
    const clipboardServer = release('@fieldnotes/sync-server', '0.30.4');
    const fogCapability = release('@fieldnotes/vtt', '0.17.2');
    const elbowCore = release('@fieldnotes/core', '0.107.0');
    const elbowSync = release('@fieldnotes/sync', '0.30.3');
    const elbowServer = release('@fieldnotes/sync-server', '0.30.3');
    const editorFocus = release('@fieldnotes/core', '0.106.1');
    const boundTextCore = release('@fieldnotes/core', '0.106.0');
    const boundTextSync = release('@fieldnotes/sync', '0.30.2');
    const boundTextServer = release('@fieldnotes/sync-server', '0.30.2');
    const wrapperHelpers = release('@fieldnotes/core', '0.105.0');
    const reactParity = release('@fieldnotes/react', '0.15.0');
    const palette = release('@fieldnotes/core', '0.104.0');
    const presentation = release('@fieldnotes/core', '0.103.0');
    const frames = release('@fieldnotes/core', '0.102.0');
    const prior = release('@fieldnotes/core', '0.101.0');

    expect(current.slice(0, 2)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.118.0' },
      { npmName: '@fieldnotes/mermaid', version: '0.1.0' },
    ]);
    expect(current.slice(2, 12)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.117.0' },
      { npmName: '@fieldnotes/ui', version: '0.7.0' },
      { npmName: '@fieldnotes/sync', version: '0.35.0' },
      { npmName: '@fieldnotes/sync-server', version: '0.36.0' },
      { npmName: '@fieldnotes/sync-redis', version: '0.17.0' },
      { npmName: '@fieldnotes/vtt', version: '0.24.0' },
      { npmName: '@fieldnotes/react', version: '0.23.1' },
      { npmName: '@fieldnotes/vue', version: '0.7.1' },
      { npmName: '@fieldnotes/svelte', version: '0.7.1' },
      { npmName: '@fieldnotes/angular', version: '0.7.1' },
    ]);
    expect(current.slice(12, 14)).toMatchObject([
      { npmName: '@fieldnotes/sync', version: '0.34.1' },
      { npmName: '@fieldnotes/sync-server', version: '0.35.1' },
    ]);
    expect(current[14]).toMatchObject({ npmName: '@fieldnotes/sync-server', version: '0.35.0' });
    expect(current[15]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.116.3' });
    expect(current[16]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.116.2' });
    expect(current.slice(17, 22)).toMatchObject([
      { npmName: '@fieldnotes/ui', version: '0.6.0' },
      { npmName: '@fieldnotes/react', version: '0.23.0' },
      { npmName: '@fieldnotes/vue', version: '0.7.0' },
      { npmName: '@fieldnotes/svelte', version: '0.7.0' },
      { npmName: '@fieldnotes/angular', version: '0.7.0' },
    ]);
    expect(current[22]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.116.1' });
    expect(current.slice(23, 27)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.116.0' },
      { npmName: '@fieldnotes/sync', version: '0.34.0' },
      { npmName: '@fieldnotes/sync-server', version: '0.34.3' },
      { npmName: '@fieldnotes/sync-redis', version: '0.16.1' },
    ]);
    expect(current.slice(27, 34)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.115.0' },
      { npmName: '@fieldnotes/ui', version: '0.5.0' },
      { npmName: '@fieldnotes/vtt', version: '0.23.0' },
      { npmName: '@fieldnotes/react', version: '0.22.0' },
      { npmName: '@fieldnotes/vue', version: '0.6.0' },
      { npmName: '@fieldnotes/svelte', version: '0.6.0' },
      { npmName: '@fieldnotes/angular', version: '0.6.0' },
    ]);
    expect(current.slice(34, 38)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.114.0' },
      { npmName: '@fieldnotes/sync', version: '0.33.0' },
      { npmName: '@fieldnotes/sync-server', version: '0.34.2' },
      { npmName: '@fieldnotes/ui', version: '0.4.0' },
    ]);
    expect(current.slice(38, 46)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.113.0' },
      { npmName: '@fieldnotes/sync', version: '0.32.0' },
      { npmName: '@fieldnotes/sync-server', version: '0.34.1' },
      { npmName: '@fieldnotes/ui', version: '0.3.0' },
      { npmName: '@fieldnotes/react', version: '0.21.0' },
      { npmName: '@fieldnotes/vue', version: '0.5.0' },
      { npmName: '@fieldnotes/svelte', version: '0.5.0' },
      { npmName: '@fieldnotes/angular', version: '0.5.0' },
    ]);
    expect(current.slice(46, 52)).toMatchObject([
      { npmName: '@fieldnotes/ui', version: '0.2.0' },
      { npmName: '@fieldnotes/react', version: '0.20.0' },
      { npmName: '@fieldnotes/vue', version: '0.4.0' },
      { npmName: '@fieldnotes/svelte', version: '0.4.0' },
      { npmName: '@fieldnotes/angular', version: '0.4.0' },
      { npmName: '@fieldnotes/vtt', version: '0.22.0' },
    ]);
    expect(current[52]).toMatchObject({ npmName: '@fieldnotes/ui', version: '0.1.0' });
    expect(current[53]).toMatchObject({ npmName: '@fieldnotes/react', version: '0.19.0' });
    expect(current[54]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.112.0' });
    expect(current[55]).toMatchObject({ npmName: '@fieldnotes/vtt', version: '0.21.2' });
    expect(current[56]).toMatchObject({ npmName: '@fieldnotes/vtt', version: '0.21.1' });
    expect(current.slice(57, 59)).toMatchObject([
      { npmName: '@fieldnotes/sync-server', version: '0.34.0' },
      { npmName: '@fieldnotes/sync-redis', version: '0.16.0' },
    ]);
    expect(current[59]).toMatchObject({ npmName: '@fieldnotes/vtt', version: '0.21.0' });
    expect(current[60]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.111.3' });
    expect(current[61]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.111.2' });
    expect(current[62]).toMatchObject({ npmName: '@fieldnotes/vtt', version: '0.20.2' });
    expect(current[63]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.111.1' });
    expect(current.slice(69, 71)).toMatchObject([
      { npmName: '@fieldnotes/sync-server', version: '0.33.1' },
      { npmName: '@fieldnotes/vtt', version: '0.20.1' },
    ]);
    expect(current.slice(71, 73)).toMatchObject([
      { npmName: '@fieldnotes/sync-server', version: '0.33.0' },
      { npmName: '@fieldnotes/vtt', version: '0.20.0' },
    ]);
    expect(current.slice(73, 75)).toMatchObject([
      { npmName: '@fieldnotes/sync-server', version: '0.32.0' },
      { npmName: '@fieldnotes/vtt', version: '0.19.0' },
    ]);
    expect(current.slice(75, 77)).toMatchObject([
      { npmName: '@fieldnotes/sync', version: '0.31.0' },
      { npmName: '@fieldnotes/sync-server', version: '0.31.0' },
    ]);
    expect(current[77]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.110.2' });
    expect(current[78]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.110.1' });
    expect(current.slice(79, 85)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.110.0' },
      { npmName: '@fieldnotes/react', version: '0.17.0' },
      { npmName: '@fieldnotes/vue', version: '0.2.0' },
      { npmName: '@fieldnotes/svelte', version: '0.2.0' },
      { npmName: '@fieldnotes/angular', version: '0.2.0' },
      { npmName: '@fieldnotes/vtt', version: '0.18.0' },
    ]);
    expect(current.slice(85, 90)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.109.0' },
      { npmName: '@fieldnotes/react', version: '0.16.0' },
      { npmName: '@fieldnotes/core', version: '0.108.0' },
      { npmName: '@fieldnotes/sync', version: '0.30.4' },
      { npmName: '@fieldnotes/sync-server', version: '0.30.4' },
    ]);
    expect(current[90]).toMatchObject({ npmName: '@fieldnotes/vtt', version: '0.17.2' });
    expect(current.slice(91, 94)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.107.0' },
      { npmName: '@fieldnotes/sync', version: '0.30.3' },
      { npmName: '@fieldnotes/sync-server', version: '0.30.3' },
    ]);
    expect(current[94]).toMatchObject({ npmName: '@fieldnotes/core', version: '0.106.1' });
    expect(current.slice(95, 98)).toMatchObject([
      { npmName: '@fieldnotes/core', version: '0.106.0' },
      { npmName: '@fieldnotes/sync', version: '0.30.2' },
      { npmName: '@fieldnotes/sync-server', version: '0.30.2' },
    ]);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/core' && entry.version === '0.110.0',
      ),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/core' && entry.version === '0.106.0',
      ),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/core' && entry.version === '0.108.0',
      ),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/core' && entry.version === '0.109.0',
      ),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/react' && entry.version === '0.16.0',
      ),
    ).toHaveLength(1);
    expect(
      current.filter((entry) => entry.npmName === '@fieldnotes/sync' && entry.version === '0.30.4'),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/sync-server' && entry.version === '0.30.4',
      ),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/core' && entry.version === '0.107.0',
      ),
    ).toHaveLength(1);
    expect(
      current.filter((entry) => entry.npmName === '@fieldnotes/sync' && entry.version === '0.30.3'),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/sync-server' && entry.version === '0.30.3',
      ),
    ).toHaveLength(1);
    expect(
      current.filter((entry) => entry.npmName === '@fieldnotes/sync' && entry.version === '0.30.2'),
    ).toHaveLength(1);
    expect(
      current.filter(
        (entry) => entry.npmName === '@fieldnotes/sync-server' && entry.version === '0.30.2',
      ),
    ).toHaveLength(1);
    for (const version of ['0.104.0', '0.103.0', '0.102.0', '0.101.0']) {
      expect(
        current.filter(
          (entry) => entry.npmName === '@fieldnotes/core' && entry.version === version,
        ),
      ).toHaveLength(1);
    }
    expect(frames).toBeDefined();
    expect(prior).toBeDefined();
    if (
      !themingCore ||
      !themingReact ||
      !themingVue ||
      !themingSvelte ||
      !themingAngular ||
      !themingVtt ||
      !svgCore ||
      !pdfReact ||
      !clipboardCore ||
      !clipboardSync ||
      !clipboardServer ||
      !fogCapability ||
      !elbowCore ||
      !elbowSync ||
      !elbowServer ||
      !editorFocus ||
      !boundTextCore ||
      !boundTextSync ||
      !boundTextServer ||
      !wrapperHelpers ||
      !reactParity ||
      !palette ||
      !presentation ||
      !frames ||
      !prior
    )
      return;
    expect(themingCore.date).toBeUndefined();
    expect(themingReact.date).toBeUndefined();
    expect(themingVue.date).toBeUndefined();
    expect(themingSvelte.date).toBeUndefined();
    expect(themingAngular.date).toBeUndefined();
    expect(themingVtt.date).toBeUndefined();
    expect(svgCore.date).toBeUndefined();
    expect(pdfReact.date).toBeUndefined();
    expect(clipboardCore.date).toBeUndefined();
    expect(clipboardSync.date).toBeUndefined();
    expect(clipboardServer.date).toBeUndefined();
    expect(fogCapability.date).toBeUndefined();
    expect(elbowCore.date).toBeUndefined();
    expect(elbowSync.date).toBeUndefined();
    expect(elbowServer.date).toBeUndefined();
    expect(editorFocus.date).toBeUndefined();
    expect(boundTextCore.date).toBeUndefined();
    expect(boundTextSync.date).toBeUndefined();
    expect(boundTextServer.date).toBeUndefined();
    expect(wrapperHelpers.date).toBeUndefined();
    expect(reactParity.date).toBeUndefined();
    expect(palette.date).toBeUndefined();
    expect(presentation.date).toBeUndefined();
    expect(frames.date).toBeUndefined();
    expect(prior.date).toBeUndefined();
    expect(releaseStatus(frames, {})).toBe('Not published yet');
  });

  it('keeps the Vue and Svelte notes out of the React 0.14.1 body', () => {
    const react = release('@fieldnotes/react', '0.14.1');
    const vue = release('@fieldnotes/vue', '0.1.0');
    const svelte = release('@fieldnotes/svelte', '0.1.0');

    expect(react?.bodyMarkdown).not.toContain('@fieldnotes/vue');
    expect(react?.bodyMarkdown).not.toContain('@fieldnotes/svelte');
    expect(vue?.bodyMarkdown).toMatch(/^\*\*Added\*\*\n\n- `@fieldnotes\/vue`, Vue bindings/);
    expect(svelte?.bodyMarkdown).toMatch(
      /^\*\*Added\*\*\n\n- `@fieldnotes\/svelte`, Svelte bindings/,
    );
    expect(svelte?.bodyMarkdown).not.toContain('### Core');
  });

  it('reads the Angular 0.1.0 body without the Tooling notes', () => {
    const angular = release('@fieldnotes/angular', '0.1.0');

    expect(angular?.bodyMarkdown).toMatch(/^\*\*Added\*\*/);
    expect(angular?.bodyMarkdown).not.toContain('Node');
  });
});

describe('displayName', () => {
  it.each([
    ['Core', '@fieldnotes/core', 'Core'],
    ['UI', '@fieldnotes/ui', 'UI'],
    ['@fieldnotes/react', '@fieldnotes/react', 'React'],
    ['@fieldnotes/sync-server', '@fieldnotes/sync-server', 'Sync server'],
    ['@fieldnotes/sync-redis', '@fieldnotes/sync-redis', 'Sync Redis'],
    ['@fieldnotes/vtt', '@fieldnotes/vtt', 'VTT'],
    ['Mermaid', '@fieldnotes/mermaid', 'Mermaid'],
    ['Vue', '@fieldnotes/vue', 'Vue'],
    ['Angular', '@fieldnotes/angular', 'Angular'],
    ['@fieldnotes/other', undefined, '@fieldnotes/other'],
  ] as const)('names %s (%s) %s', (pkg, npmName, expected) => {
    expect(displayName({ package: pkg, npmName })).toBe(expected);
  });
});

describe('releaseStatus', () => {
  const npm = { '0.96.0': '2026-10-20' };

  it.each([
    ['a version npm dates', { version: '0.96.0' }, npm, 'Released 2026-10-20'],
    [
      'a dated version npm lacks',
      { version: '0.91.0', date: '2026-10-18' },
      npm,
      'Released 2026-10-18',
    ],
    ['an undated version npm lacks', { version: '0.97.0' }, npm, 'Not published yet'],
    ['any version when the read failed', { version: '0.97.0' }, undefined, undefined],
    [
      'a dated version when the read failed',
      { version: '0.91.0', date: '2026-10-18' },
      undefined,
      undefined,
    ],
  ])('gives %s', (_case, release, dates, expected) => {
    expect(releaseStatus(release, dates)).toBe(expected);
  });
});
