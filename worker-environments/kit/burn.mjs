import { closeSync, fsyncSync, openSync, writeSync } from "node:fs";
const path = `${process.env.RUNNER_TEMP}/burn${process.pid}`;
const bytes = Buffer.alloc(8 * 2 ** 20, 1);
for (;;) {
  const end = Date.now() + 300;
  while (Date.now() < end);
  const file = openSync(path, "w");
  writeSync(file, bytes);
  fsyncSync(file);
  closeSync(file);
}
