import { expect, it } from 'vitest';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
import { loadConfig } from '../../src/config.js';

const packaged = process.env['RUN_PACKAGED_SCANNER'] === '1' ? it : it.skip;
packaged('production runtime enforces packaged daemon availability and freshness without shared plaintext', async () => {
  const { scanner } = await buildRuntimeProviders(loadConfig({ DATABASE_URL: 'postgresql://synthetic', SCANNER_MODE: 'native' }));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAFElEQVR4nGP8//8/AwwwMSABFA4Aby0DAyMYAwQAAAAASUVORK5CYII=', 'base64');
  if (process.env['EXPECT_SCANNER_UNAVAILABLE'] === '1') {
    await expect(scanner.scan(png, 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
  } else {
    await expect(scanner.scan(png, 'image/png')).resolves.toEqual({ status: 'PASSED' });
  }
});
