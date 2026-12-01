const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { randomUUID } = require('node:crypto');
const { hashPassword, validPassword } = require('./passwords.cjs');

function assertApiStopped() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: Number(process.env.PORT || 3000) });
    socket.setTimeout(2000);
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error('Az API portja használatban van. Állítsd le az API-t, majd próbáld újra.'));
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('Nem sikerült ellenőrizni az API portját.'));
    });
    socket.once('error', (error) => {
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
  });
}

function readHidden(prompt) {
  if (!process.stdin.isTTY) {
    throw new Error('A jelszó megadásához interaktív terminál szükséges.');
  }
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(prompt);
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const onKey = (text, key) => {
      if (key && key.ctrl && key.name === 'c') {
        finish();
        reject(new Error('A beállítás megszakítva.'));
      } else if (key && key.name === 'return') {
        finish();
        resolve(value);
      } else if (key && key.name === 'backspace') {
        value = Array.from(value).slice(0, -1).join('');
      } else if (text && !/[\x00-\x1f\x7f]/.test(text)) {
        value += text;
      }
    };
    function finish() {
      process.stdin.removeListener('keypress', onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
    }
    process.stdin.on('keypress', onKey);
  });
}

async function main() {
  const username = process.argv[2];
  if (!username || !/^[a-zA-Z0-9._-]{3,40}$/.test(username) || process.argv.length !== 3) {
    throw new Error('Használat: npm.cmd run setup-admin -- FELHASZNALONEV');
  }
  await assertApiStopped();
  const databasePath = path.join(__dirname, 'db.json');
  const state = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  if (state.accounts !== undefined && !Array.isArray(state.accounts)) {
    throw new Error('Hibás fiókgyűjtemény az adatbázisban.');
  }
  if (state.accountCredentials !== undefined && !Array.isArray(state.accountCredentials)) {
    throw new Error('Hibás jelszógyűjtemény az adatbázisban.');
  }
  const accounts = state.accounts || [];
  let account = accounts.find((item) => item.username.toLowerCase() === username.toLowerCase());
  if (!account) {
    if (accounts.some((item) => item.role === 'admin' && item.active)) {
      throw new Error('A megadott adminfiók nem található.');
    }
    account = { id: randomUUID(), name: username, username, role: 'admin', active: true };
    accounts.push(account);
  }
  if (account.role !== 'admin' || !account.active) {
    throw new Error('A megadott fiók nem aktív adminisztrátor.');
  }
  const password = await readHidden('Új adminjelszó (legalább 12 karakter): ');
  const confirmation = await readHidden('Jelszó újra: ');
  if (!validPassword(password) || password !== confirmation) {
    throw new Error('A jelszavak nem egyeznek, vagy a jelszó nem megfelelő.');
  }
  const credentials = state.accountCredentials || [];
  const credential = credentials.find((item) => item.accountId === account.id);
  const passwordHash = hashPassword(password);
  if (credential) credential.passwordHash = passwordHash;
  else credentials.push({ accountId: account.id, passwordHash });
  state.accounts = accounts;
  state.accountCredentials = credentials;
  const temporaryPath = `${databasePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(state, null, 2), { flag: 'wx' });
    fs.renameSync(temporaryPath, databasePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  console.log('Az adminjelszó beállítva. Indítsd újra az API-t.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
