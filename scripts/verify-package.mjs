import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'guardian-package-'));
const env = {
  ...process.env,
  npm_config_cache: join(temp, 'cache'),
  npm_config_audit: 'false',
  npm_config_fund: 'false',
};
function run(cmd, args, cwd = root) {
  return execFileSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 180000 });
}
try {
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp]));
  const revision = run('git', ['rev-parse', 'HEAD']).trim();
  for (const [name, source] of [
    ['tarball', join(temp, packed[0].filename)],
    ['git', 'git+' + pathToFileURL(root).href + '#' + revision],
  ]) {
    const dir = join(temp, name);
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'guardian-consumer', private: true, type: 'module' }),
    );
    run('npm', ['install', '--no-audit', '--no-fund', source], dir);
    const bin = join(dir, 'node_modules', '.bin', 'trailing-stop-guardian');
    assert.match(run(bin, ['--help'], dir), /trailing-stop-guardian 0.1.0/);
    const fixture = join(dir, 'node_modules', 'trailing-stop-guardian', 'fixtures', 'market.json');
    const position = [
      '--exchange',
      'gateio',
      '--market',
      'spot',
      '--symbol',
      'BTC_USDT',
      '--side',
      'long',
      '--size',
      '0.01',
      '--entry-price',
      '65000',
      '--trail-pct',
      '2',
      '--fixture',
      fixture,
      '--format',
      'json',
    ];
    assert.equal(JSON.parse(run(bin, ['plan', ...position], dir)).stop, '63700');
    const lines = run(bin, ['watch', ...position, '--max-cycles', '1'], dir)
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(lines[0].mode, 'dry-run');
    assert.equal(lines.at(-1).updates, 1);
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import * as lib from 'trailing-stop-guardian';
      assert.equal(lib.exchanges.length,6);
      for(const name of ['createAdapters','fixtureAdapter','fetchMarketSnapshot','computeAtr','computeTrailingStop','planStop','watchTrailingStop','cancelRunOrders','GuardianJournal'])
        assert.equal(typeof lib[name],'function',name);
    `,
      ],
      dir,
    );
    console.log(name + ' install passed CLI help, fixture plan/watch and ESM export checks');
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
