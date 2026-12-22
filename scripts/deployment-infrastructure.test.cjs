const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const UTILITY = path.join(ROOT, "scripts", "deployment-infrastructure.cjs");

function run(args) {
  return spawnSync(process.execPath, [UTILITY, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("artifact verification passes and detects modification", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taskchain-artifact-"));
  const artifact = path.join(dir, "escrow.wasm");
  const metadata = path.join(dir, "metadata.json");
  fs.writeFileSync(artifact, "wasm-test-content");
  fs.writeFileSync(metadata, JSON.stringify({ wasm_sha256: crypto.createHash("sha256").update("wasm-test-content").digest("hex") }));

  let result = run(["verify-artifact", artifact, metadata]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Artifact Integrity: PASSED/);

  fs.writeFileSync(artifact, "modified");
  result = run(["verify-artifact", artifact, metadata]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Artifact hash mismatch/);
});

test("missing artifact fails verification", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taskchain-missing-"));
  const result = run(["verify-artifact", path.join(dir, "missing.wasm"), path.join(dir, "missing.json")]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Artifact is missing|Build metadata is missing/);
});

test("testnet and mainnet configurations validate and remain isolated", () => {
  for (const network of ["testnet", "mainnet"]) {
    const result = run(["validate-config", network]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Configuration: PASSED \\(${network}\\)`));
  }
  const mismatch = run(["validate-config", "unexpected"]);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /Network must be exactly/);
});

test("mainnet approval is required by deployment command", () => {
  const result = run(["deploy", "mainnet"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Mainnet deployment is blocked/);
});

test("invalid deployment record is rejected", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taskchain-record-"));
  const record = path.join(dir, "invalid.json");
  fs.writeFileSync(record, JSON.stringify({ network: "testnet" }));
  const result = run(["verify-deployment", record]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing required field/);
});
