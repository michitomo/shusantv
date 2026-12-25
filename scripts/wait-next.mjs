// GitHub Actions から実行: 次の一覧更新まで待ち、続けるかどうかを next=true/false で出力する。
import { appendFile } from "node:fs/promises";
import { waitForNext } from "../lib/watch.mjs";
const { next, reason } = await waitForNext({ failures: Number(process.env.FAILURES) || 0, log: console.log });
console.log(`next=${next} (${reason})`);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `next=${next}\n`);
