import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { saveStoredAuth } from './auth.ts';
import { ensureDataDir, loadConfig } from './config.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  ensureDataDir(config.dataDir);

  let password = process.env.LAN_DRIVE_PASSWORD?.trim() || '';

  if (!password) {
    const rl = readline.createInterface({ input, output });
    try {
      password = (await rl.question('Enter LAN Drive password (8+ chars recommended): ')).trim();
    } finally {
      rl.close();
    }
  }

  if (password.length < 4) {
    console.error('Error: Password must be at least 4 characters.');
    process.exit(1);
  }

  saveStoredAuth(config.authFile, password);
  console.log(`Password hash saved to ${config.authFile}`);
}

main().catch((err) => {
  console.error('Failed to initialize auth:', err);
  process.exit(1);
});
