import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

if (process.platform === "linux") {
  const source = fileURLToPath(new URL("./launch.c", import.meta.url));
  const program = fileURLToPath(new URL("../../dist/language-server-sandbox", import.meta.url));
  execFileSync("cc", ["-std=c11", "-O2", "-Wall", "-Werror", source, "-o", program], { stdio: "inherit" });
}
