import readline from 'node:readline';
import { Writable } from 'node:stream';

/** Asks for a password without showing it. For scripts that run without a person, it can come from an environment variable. */
export async function askPassword(question, fromEnvironment) {
  if (fromEnvironment) return fromEnvironment;
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal, so that it can ask for the password.');
  const ask = (text) => new Promise((resolve) => {
    let isSilent = false;
    const output = new Writable({ write(chunk, encoding, done) { if (!isSilent) process.stdout.write(chunk, encoding); done(); } });
    const reader = readline.createInterface({ input: process.stdin, output, terminal: true });
    reader.question(text, (answer) => { reader.close(); process.stdout.write('\n'); resolve(answer); });
    isSilent = true;
  });
  const password = await ask(`${question}: `);
  if (password !== await ask('The same again: ')) throw new Error('The two entries are different. Nothing was changed.');
  return password;
}

/** Reads `--name value` pairs. Anything unknown stops the script, so a typing error is not passed over. */
export function readOptions(args, known) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !known.includes(name) || args[i + 1] === undefined) throw new Error(`Not understood: ${args[i]}. Known: ${known.map((k) => `--${k}`).join(', ')}.`);
    options[name] = args[i + 1];
  }
  return options;
}
