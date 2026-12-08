import { writeFile } from 'node:fs/promises';
import { UI_STYLES } from '../dist/styles.js';

await writeFile(new URL('../dist/styles.css', import.meta.url), UI_STYLES);
