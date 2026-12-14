const DIR = "mods/my-files/icons-mit/";
const icon = (name) => DIR + name + ".svg";

const NAMES = {
  "dockerfile": "docker",
  "docker-compose.yml": "docker",
  "docker-compose.yaml": "docker",
  "compose.yml": "docker",
  "compose.yaml": "docker",
  ".dockerignore": "docker",
  "build.gradle": "gradle",
  "build.gradle.kts": "gradle",
  "settings.gradle": "gradle",
  "settings.gradle.kts": "gradle",
  "gradle.properties": "gradle",
  "gradlew": "gradle",
  "gradlew.bat": "gradle",
  "androidmanifest.xml": "android",
  "podfile": "ruby",
  "podfile.lock": "lock",
  "package.swift": "swift",
  "cartfile": "ruby",
  "cartfile.resolved": "lock",
  "gemfile": "ruby",
  "gemfile.lock": "lock",
  "makefile": "makefile",
  "cmakelists.txt": "cmake",
  "go.mod": "go-mod",
  "go.sum": "go-mod",
  "cargo.toml": "rust",
  "cargo.lock": "lock",
  "package.json": "nodejs",
  "package-lock.json": "npm",
  "yarn.lock": "yarn",
  "pnpm-lock.yaml": "pnpm",
  "tsconfig.json": "tsconfig",
  "pubspec.yaml": "dart",
  "pubspec.lock": "lock",
  "info.plist": "settings",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".editorconfig": "editorconfig",
  "changelog.md": "changelog",
  "changelog": "changelog",
};

const EXT = {
  kt: "kotlin",
  kts: "kotlin",
  java: "java",
  jar: "jar",
  swift: "swift",
  m: "objective-c",
  mm: "objective-cpp",
  h: "h",
  hpp: "hpp",
  c: "c",
  cpp: "cpp",
  cc: "cpp",
  dart: "dart",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "react",
  ts: "typescript",
  tsx: "react_ts",
  py: "python",
  go: "go",
  rs: "rust",
  rb: "ruby",
  php: "php",
  cs: "csharp",
  sql: "database",
  db: "database",
  sqlite: "database",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "settings",
  conf: "settings",
  xml: "xml",
  html: "html",
  htm: "html",
  plist: "settings",
  gradle: "gradle",
  properties: "settings",
  md: "markdown",
  mdx: "markdown",
  adoc: "asciidoc",
  asciidoc: "asciidoc",
  sh: "console",
  bash: "console",
  zsh: "console",
  fish: "console",
  ps1: "powershell",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  ico: "image",
  heic: "image",
  svg: "svg",
  pdf: "pdf",
  zip: "zip",
  lock: "lock",
  proto: "proto",
  graphql: "graphql",
  gql: "graphql",
  tf: "terraform",
  tfvars: "terraform",
  css: "css",
  scss: "sass",
  sass: "sass",
  storyboard: "xml",
  xib: "xml",
  xcconfig: "settings",
  pbxproj: "settings",
  entitlements: "settings",
  txt: "document",
  log: "log",
};

const TESTS = [
  [/\.(test|spec)\.[cm]?tsx$/i, "test-ts"],
  [/\.(test|spec)\.[cm]?ts$/i, "test-ts"],
  [/\.(test|spec)\.jsx$/i, "test-jsx"],
  [/\.(test|spec)\.[cm]?js$/i, "test-js"],
];

const FOLDERS = {
  "android": "folder-android",
  "androidapp": "folder-android",
  "ios": "folder-ios",
  "iosapp": "folder-ios",
  "shared": "folder-shared",
  "src": "folder-src",
  "source": "folder-src",
  "sources": "folder-src",
  "test": "folder-test",
  "tests": "folder-test",
  "__tests__": "folder-test",
  "spec": "folder-test",
  "docs": "folder-docs",
  "doc": "folder-docs",
  "scripts": "folder-scripts",
  "script": "folder-scripts",
  "gradle": "folder-gradle",
  "build": "folder-dist",
  "dist": "folder-dist",
  "assets": "folder-resource",
  "resources": "folder-resource",
  "res": "folder-resource",
  "images": "folder-images",
  "config": "folder-config",
  "configs": "folder-config",
  "fastlane": "folder-fastlane",
  ".github": "folder-github",
  "node_modules": "folder-node",
  "lib": "folder-lib",
  "docker": "folder-docker",
  "flutter": "folder-flutter",
  "kotlin": "folder-kotlin",
  "java": "folder-java",
  ".git": "folder-git",
  ".vscode": "folder-vscode",
  "xcodeproj": "folder-config",
  "xcworkspace": "folder-config",
  "xcassets": "folder-images",
};

export function fileIcon(name) {
  const lower = name.toLowerCase();
  const exact = NAMES[lower];
  if (exact) return icon(exact);
  if (lower === ".env" || lower.startsWith(".env.")) return icon("tune");
  if (lower.startsWith("readme")) return icon("readme");
  if (lower.startsWith("license") || lower.startsWith("licence")) return icon("certificate");
  for (const [re, ic] of TESTS) if (re.test(name)) return icon(ic);
  if (lower.endsWith(".d.ts")) return icon("typescript-def");
  const dot = lower.lastIndexOf(".");
  const hit = dot >= 0 ? EXT[lower.slice(dot + 1)] : null;
  if (hit) {
    if ((hit === "yaml") && (lower.includes("k8s") || lower.includes("kubernetes"))) return icon("kubernetes");
    return icon(hit);
  }
  return icon("file");
}

export function folderIcon(name, open) {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const base = FOLDERS[lower] || (dot > 0 ? FOLDERS[lower.slice(dot + 1)] : null) || "folder";
  return icon(open ? base + "-open" : base);
}
