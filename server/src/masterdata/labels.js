import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Interface texts, read from the same file the screens use, so Excel headings match them. */
export function loadLabels(uiDir) {
  const texts = new Map();
  for (const line of readFileSync(path.join(uiDir, 'i18n/i18n.properties'), 'utf8').split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0 && !line.startsWith('#')) {
      const value = line.slice(at + 1).trim().replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      texts.set(line.slice(0, at).trim(), value);
    }
  }
  const get = (key) => texts.get(key) ?? key;
  return {
    get,
    // The screens show "Status"; a Yes/No column needs a name that answers the question.
    field: (name) => texts.get(`column_${name}`) ?? get(`field_${name}`),
    // Reports mix fields of several records, so some need a fuller name than on a page about one.
    report: (name) => texts.get(`report_${name}`) ?? get(`field_${name}`),
    option: (field, value) => get(`enum_${field}_${value}`),
  };
}
