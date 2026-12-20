/**
 * Next.js 启动器：为服务端进程启用 Node 内置的环境变量代理。
 *
 * 背景：Node 的 fetch（undici）默认不读取系统代理，维基等境外图源会连接超时。
 * Node 24+ 支持 `--use-env-proxy` 开关，但必须在进程启动前开启，无法通过 .env 生效，
 * 因此用本脚本读取 .env 中的 HTTPS_PROXY / HTTP_PROXY / NO_PROXY 后拉起 Next。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const root = process.cwd();

/** 极简 .env 解析：只取 KEY=VALUE，忽略注释与空行 */
function loadEnvFile(file) {
  if (!existsSync(file)) return {};
  const result = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/**
 * 读取本地环境变量：.env.local 覆盖 .env（与 Next 的优先级保持一致）。
 *
 * 说明：这里读到的变量会直接注入子进程，因此必须遵循同样的覆盖顺序；
 * 否则 .env 里的空占位（如 GOOGLE_MAPS_API_KEY=""）会先占住 process.env，
 * 导致 Next 不再用 .env.local 的真实值覆盖。
 */
const fileEnv = {
  ...loadEnvFile(resolve(root, ".env")),
  ...loadEnvFile(resolve(root, ".env.local")),
};
const env = { ...fileEnv, ...process.env };
const proxy =
  env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || "";
const command = process.argv[2] ?? "dev";
const nodeMajor = Number(process.versions.node.split(".")[0]);

const args = [];
if (proxy && nodeMajor >= 24) args.push("--use-env-proxy");
args.push(require.resolve("next/dist/bin/next"), command);

if (proxy) {
  console.log(`[dev] 已为 Node 启用代理：${proxy}`);
} else {
  console.log("[dev] 未配置 HTTPS_PROXY，服务端将直连外网（维基可能不可达）");
}

const child = spawn(process.execPath, args, { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
