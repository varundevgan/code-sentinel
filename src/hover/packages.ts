export interface PackageDoc {
  name: string;
  summary: string;
  homepage?: string;
  npmUrl: string;
  kind: "package" | "node" | "local";
}

const NODE_MODULES = new Set([
  "assert",
  "buffer",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "querystring",
  "readline",
  "stream",
  "string_decoder",
  "timers",
  "tls",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
]);

const KNOWN: Record<string, { summary: string; homepage: string }> = {
  react: { summary: "A library for building user interfaces from components.", homepage: "https://react.dev" },
  "react-dom": { summary: "React's DOM renderer.", homepage: "https://react.dev" },
  vue: { summary: "A framework for building user interfaces.", homepage: "https://vuejs.org" },
  express: { summary: "A small web framework for Node.js.", homepage: "https://expressjs.com" },
  fastify: { summary: "A fast web framework for Node.js.", homepage: "https://fastify.dev" },
  koa: { summary: "A lightweight middleware framework for Node.js.", homepage: "https://koajs.com" },
  lodash: { summary: "Utility functions for arrays, objects, and strings.", homepage: "https://lodash.com" },
  axios: { summary: "A promise-based HTTP client for the browser and Node.js.", homepage: "https://axios-http.com" },
  zod: { summary: "TypeScript-first schema validation.", homepage: "https://zod.dev" },
  next: { summary: "A React framework for server-rendered and static apps.", homepage: "https://nextjs.org" },
  vitest: { summary: "A Vite-native unit test runner.", homepage: "https://vitest.dev" },
  jest: { summary: "A JavaScript test runner with mocks and assertions.", homepage: "https://jestjs.io" },
  mocha: { summary: "A flexible test runner for Node.js and the browser.", homepage: "https://mochajs.org" },
  typescript: { summary: "The TypeScript language and compiler.", homepage: "https://www.typescriptlang.org" },
  eslint: { summary: "A linter for finding problems in JavaScript and TypeScript.", homepage: "https://eslint.org" },
  prettier: { summary: "An opinionated code formatter.", homepage: "https://prettier.io" },
  dotenv: { summary: "Loads environment variables from a .env file.", homepage: "https://github.com/motdotla/dotenv" },
  chalk: { summary: "Styles terminal strings with color.", homepage: "https://github.com/chalk/chalk" },
  commander: { summary: "A toolkit for building command-line interfaces.", homepage: "https://github.com/tj/commander.js" },
  yargs: { summary: "A parser for command-line arguments.", homepage: "https://yargs.js.org" },
  rxjs: { summary: "A library for reactive streams using Observables.", homepage: "https://rxjs.dev" },
  redux: { summary: "A predictable state container.", homepage: "https://redux.js.org" },
  vite: { summary: "A frontend build tool and dev server.", homepage: "https://vite.dev" },
  webpack: { summary: "A module bundler for JavaScript applications.", homepage: "https://webpack.js.org" },
  dayjs: { summary: "A small library for parsing and formatting dates.", homepage: "https://day.js.org" },
  uuid: { summary: "Creates RFC compliant UUIDs.", homepage: "https://github.com/uuidjs/uuid" },
  ws: { summary: "A WebSocket client and server for Node.js.", homepage: "https://github.com/websockets/ws" },
  prisma: { summary: "A database ORM and query builder.", homepage: "https://www.prisma.io" },
  pg: { summary: "A PostgreSQL client for Node.js.", homepage: "https://node-postgres.com" },
  mongoose: { summary: "An object-document mapper for MongoDB.", homepage: "https://mongoosejs.com" },
};

export function lookupPackage(specifier: string): PackageDoc | undefined {
  const trimmed = specifier.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith(".") || trimmed.startsWith("/") || trimmed.startsWith("file:")) {
    return {
      name: trimmed,
      summary: "This import points at another file in the project. Code Sentinel analyses one file at a time, so that module is not loaded here.",
      kind: "local",
      npmUrl: "",
    };
  }

  const nodeName = nodeBuiltinName(trimmed);
  if (nodeName) {
    const page = nodeName === "fs/promises" ? "fs" : nodeName.split("/")[0];
    return {
      name: nodeName,
      summary: `Node.js built-in module \`${nodeName}\`. It ships with Node and is not installed from npm.`,
      homepage: `https://nodejs.org/api/${page}.html`,
      npmUrl: "",
      kind: "node",
    };
  }

  const name = packageName(trimmed);
  if (!name) return undefined;
  const known = KNOWN[name];
  return {
    name,
    summary: known?.summary ?? `Package \`${name}\` from the npm registry.`,
    homepage: known?.homepage,
    npmUrl: `https://www.npmjs.com/package/${name}`,
    kind: "package",
  };
}

function nodeBuiltinName(specifier: string): string | undefined {
  const bare = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
  if (bare === "fs/promises" || bare === "stream/promises" || bare === "path/posix" || bare === "path/win32") return bare;
  const head = bare.split("/")[0];
  if (!specifier.startsWith("node:") && bare.includes("/")) return undefined;
  if (NODE_MODULES.has(head)) return head;
  return undefined;
}

function packageName(specifier: string): string | undefined {
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) {
    if (parts.length < 2 || !parts[1]) return undefined;
    return `${parts[0]}/${parts[1]}`;
  }
  if (!parts[0] || parts[0].startsWith("@")) return undefined;
  return parts[0];
}

export function formatPackageMarkdown(doc: PackageDoc): string {
  const lines = [`**${doc.name}**`, "", doc.summary];
  const links: string[] = [];
  if (doc.homepage) links.push(`[Documentation](${doc.homepage})`);
  if (doc.npmUrl) links.push(`[npm](${doc.npmUrl})`);
  if (links.length > 0) {
    lines.push("", links.join(" · "));
  }
  return lines.join("\n");
}
