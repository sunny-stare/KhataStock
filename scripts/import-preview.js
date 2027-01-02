const fs = require('node:fs');
const path = require('node:path');
const { files, previewOpening } = require('../lib/opening-preview');

const [, , directory, option, ...extra] = process.argv;
if (!directory || directory.startsWith('--') || (option && option !== '--snapshot') || extra.length) {
  console.error('Usage: npm run --silent db:preview -- <csv-directory> [--snapshot]');
  process.exitCode = 2;
} else {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const sources = Object.fromEntries(files.map(file => {
    try {
      return [file, decoder.decode(fs.readFileSync(path.join(directory, file)))];
    } catch {
      return [file, null];
    }
  }));
  const { snapshot, ...report } = previewOpening(sources);
  const output = JSON.stringify(option && report.ok ? snapshot : report, null, 2);
  if (!report.ok) process.exitCode = 1;
  if (option && !report.ok) console.error(output);
  else console.log(output);
}
