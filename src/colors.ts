import * as vscode from 'vscode';
import type { Colors } from './insetHtml';

/** The defaults are in package.json. The names here are those of the settings. */
export function readColors(log: vscode.LogOutputChannel): Colors {
  const settings = vscode.workspace.getConfiguration('inlineReview.colors');
  const read = (name: keyof Colors) => {
    const value = settings.get<unknown>(name);
    // Goes into CSS, so nothing but a colour may pass.
    if (typeof value === 'string' && /^#[0-9a-f]{3,8}$|^(rgb|hsl)a?\([\d\s.,%/]+\)$/i.test(value.trim())) {
      return value.trim();
    }
    log.warn(`inlineReview.colors.${name} is not a colour, using the default: ${JSON.stringify(value)}`);
    return String(settings.inspect(name)?.defaultValue);
  };
  return {
    addedLine: read('addedLine'),
    removedLine: read('removedLine'),
    acceptButton: read('acceptButton'),
    rejectButton: read('rejectButton'),
  };
}
