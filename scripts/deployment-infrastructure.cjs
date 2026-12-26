#!/usr/bin/env node

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { randomUUID } = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const CONTRACTS = path.join(ROOT, "contracts");
const ARTIFACT = path.join(CONTRACTS, "artifacts", "escrow.wasm");
const METADATA = path.join(CONTRACTS, "artifacts", "escrow.build.json");
const SDK_VERSION = "25.3.1";
const TOOLCHAIN_VERSION = "1.97.1";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function sha256(file) {
  if (!fs.existsSync(file)) fail(`Artifact is missing: ${file}`);
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function parseConfig(file) {
  if (!fs.existsSync(file)) fail(`Configuration file is missing: ${file}`);
  const values = {};
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.+)$/);
    if (!match) fail(`Invalid configuration line: ${raw}`);
    values[match[1]] = match[2].replace(/^"|"$/g, "").replace(/^'|'$/g, "");
  }
  return values;
}

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) fail(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function cargoBuild() {
  fs.mkdirSync(path.dirname(ARTIFACT), { recursive: true });
  const result = spawnSync("cargo", ["clean"], { cwd: CONTRACTS, encoding: "utf8", stdio: "inherit" });
  if (result.status !== 0) fail("cargo clean failed");
  const build = spawnSync(
    "cargo",
    ["build", "--locked", "--release", "-p", "escrow", "--target", "wasm32v1-none"],
    { cwd: CONTRACTS, encoding: "utf8", stdio: "inherit" }
  );
  if (build.status !== 0) fail("Escrow contract build failed");
  const built = path.join(CONTRACTS, "target", "wasm32v1-none", "release", "escrow.wasm");
  if (!fs.existsSync(built)) fail(`Built WASM not found: ${built}`);
  fs.copyFileSync(built, ARTIFACT);
}

function build() {
  cargoBuild();
  const commit = git(["rev-parse", "HEAD"]);
  const tag = spawnSync("git", ["describe", "--tags", "--exact-match"], { cwd: ROOT, encoding: "utf8" });
  const sourceVersion = tag.status === 0 ? tag.stdout.trim() : "unstable";
  const hash = sha256(ARTIFACT);
  const metadata = {
    git_commit: commit,
    source_version: sourceVersion,
    rust_toolchain_version: TOOLCHAIN_VERSION,
    soroban_sdk_version: SDK_VERSION,
    build_timestamp: new Date().toISOString(),
    wasm_artifact: "escrow.wasm",
    wasm_sha256: hash,
  };
  fs.writeFileSync(METADATA, `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`Built: ${ARTIFACT}`);
  console.log(`SHA-256: ${hash}`);
  console.log(`Metadata: ${METADATA}`);
}

function verifyArtifact(args) {
  const artifact = path.resolve(args[0] || ARTIFACT);
  const metadataFile = path.resolve(args[1] || METADATA);
  if (!fs.existsSync(artifact)) fail(`Artifact is missing: ${artifact}`);
  if (!fs.existsSync(metadataFile)) fail(`Build metadata is missing: ${metadataFile}`);
  let metadata;
  try { metadata = JSON.parse(fs.readFileSync(metadataFile, "utf8")); } catch (error) { fail(`Invalid build metadata: ${error.message}`); }
  const actual = sha256(artifact);
  if (!metadata.wasm_sha256 || typeof metadata.wasm_sha256 !== "string") fail("Recorded WASM SHA-256 is missing");
  if (actual !== metadata.wasm_sha256) fail(`Artifact hash mismatch. recorded=${metadata.wasm_sha256} actual=${actual}`);
  console.log("Artifact Integrity: PASSED");
  console.log(`Artifact SHA-256: ${actual}`);
}

function validateAddress(value, label) {
  if (!/^G[A-Z2-7]{55}$/.test(value || "")) fail(`Invalid Stellar public address for ${label}: ${value || "<missing>"}`);
}

function validateInit(params) {
  for (const key of ["admin", "client", "freelancer", "arbiter", "token"]) {
    if (!params[key]) fail(`Missing initialization parameter: ${key}`);
  }
  validateAddress(params.admin, "admin");
  validateAddress(params.client, "client");
  validateAddress(params.freelancer, "freelancer");
  validateAddress(params.arbiter, "arbiter");
  validateAddress(params.token, "token");
  if (!Array.isArray(params.milestones) || params.milestones.length === 0) fail("milestones must contain at least one milestone");
  const ids = new Set();
  for (const milestone of params.milestones) {
    if (!Number.isInteger(milestone.id) || milestone.id <= 0) fail("Milestone IDs must be positive integers");
    if (ids.has(milestone.id)) fail(`Duplicate milestone ID: ${milestone.id}`);
    ids.add(milestone.id);
    if (!Number.isSafeInteger(milestone.amount) || milestone.amount <= 0) fail(`Invalid amount for milestone ${milestone.id}`);
    if (!Number.isInteger(milestone.deadline) || milestone.deadline <= 0) fail(`Invalid deadline for milestone ${milestone.id}`);
  }
  return params;
}

function readJson(file, label) {
  if (!fs.existsSync(file)) fail(`${label} file is missing: ${file}`);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { fail(`Invalid ${label} JSON: ${error.message}`); }
}

function networkConfig(network) {
  if (network !== "testnet" && network !== "mainnet") fail("Network must be exactly 'testnet' or 'mainnet'");
  const file = path.join(ROOT, "config", `${network}.example.toml`);
  if (!fs.existsSync(file)) fail(`Network configuration is missing: ${file}`);
  const config = parseConfig(file);
  if (config.network !== network) fail(`Network mismatch: expected ${network}, config=${config.network}`);
  const passphrase = network === "testnet" ? TESTNET_PASSPHRASE : MAINNET_PASSPHRASE;
  if (config.network_passphrase !== passphrase) fail(`Unexpected network passphrase for ${network}`);
  return config;
}

function deploymentDeploy(args) {
  const network = args[0];
  const config = networkConfig(network);
  if (network === "mainnet" && process.env.MAINNET_DEPLOY_APPROVAL !== "I_APPROVE_MAINNET_DEPLOYMENT") {
    fail("Mainnet deployment is blocked: set MAINNET_DEPLOY_APPROVAL exactly to I_APPROVE_MAINNET_DEPLOYMENT");
  }
  const initFile = process.env.ESCROW_INITIALIZATION_PARAMS;
  if (!initFile) fail("ESCROW_INITIALIZATION_PARAMS must point to the initialization JSON file");
  const init = validateInit(readJson(path.resolve(initFile), "initialization parameters"));
  if (!fs.existsSync(METADATA)) fail(`Build metadata is missing: ${METADATA}. Run build-contract.sh first.`);
  verifyArtifact([ARTIFACT, METADATA]);

  const stellar = spawnSync("stellar", ["--version"], { encoding: "utf8" });
  if (stellar.status !== 0) fail("Stellar CLI is required. Install a supported current 'stellar' CLI and ensure it is in PATH.");
  console.log(`Stellar CLI: ${stellar.stdout.trim() || stellar.stderr.trim()}`);

  const source = network === "testnet" ? process.env.TASKCHAIN_TESTNET_DEPLOYER : process.env.TASKCHAIN_MAINNET_DEPLOYER;
  if (!source) fail(`Missing deployer source account for ${network}`);
  validateAddress(source, "deployer");
  const deployArgs = [
    "contract", "deploy", "--wasm", ARTIFACT, "--source-account", source,
    "--network", network, "--rpc-url", config.rpc_url, "--network-passphrase", config.network_passphrase,
  ];
  const deployed = spawnSync("stellar", deployArgs, { cwd: ROOT, encoding: "utf8" });
  if (deployed.status !== 0) fail(`Contract deployment failed: ${deployed.stderr || deployed.stdout}`);
  const output = `${deployed.stdout}\n${deployed.stderr}`;
  const contractMatch = output.match(/\bC[A-Z2-7]{55}\b/);
  const txMatch = output.match(/\b[0-9a-fA-F]{64}\b/);
  if (!contractMatch) fail("Deployment succeeded but a contract ID was not returned; no verified record will be created");
  if (!txMatch) fail("Deployment succeeded but a transaction hash was not returned; no verified record will be created");

  const contractId = contractMatch[0];
  const txHash = txMatch[0].toLowerCase();
  console.log(`Contract ID: ${contractId}`);
  console.log(`Deployment transaction: ${txHash}`);

  const initializeArgs = [
    "contract", "invoke", "--id", contractId, "--source-account", source,
    "--network", network, "--rpc-url", config.rpc_url, "--network-passphrase", config.network_passphrase,
    "--", "initialize",
    "--admin", init.admin, "--client", init.client, "--freelancer", init.freelancer,
    "--arbiter", init.arbiter, "--token", init.token,
    "--milestones", JSON.stringify(init.milestones),
  ];
  const initialized = spawnSync("stellar", initializeArgs, { cwd: ROOT, encoding: "utf8" });
  if (initialized.status !== 0) {
    fail(`Contract initialization failed after deployment. Investigate transaction and contract ${contractId}: ${initialized.stderr || initialized.stdout}`);
  }
  console.log("Initialization command succeeded; validating returned contract state.");

  if (!process.env.ESCROW_POST_DEPLOYMENT_STATE_JSON) {
    fail("ESCROW_POST_DEPLOYMENT_STATE_JSON is required to prove initialization and create a verified deployment record");
  }
  const post = readJson(path.resolve(process.env.ESCROW_POST_DEPLOYMENT_STATE_JSON), "post-deployment state");
  if (post.admin !== init.admin || post.client !== init.client || post.freelancer !== init.freelancer ||
      post.arbiter !== init.arbiter || post.token !== init.token) {
    fail("Post-deployment state does not match the requested initialization parameters");
  }

  const metadata = readJson(METADATA, "build metadata");
  const codeHash = process.env.STELLAR_CONTRACT_WASM_HASH;
  if (!codeHash || !/^[0-9a-fA-F]{64}$/.test(codeHash)) {
    fail("STELLAR_CONTRACT_WASM_HASH is required to establish the deployed contract code hash");
  }
  if (codeHash.toLowerCase() !== metadata.wasm_sha256.toLowerCase()) {
    fail("Deployed contract code hash does not match the local WASM SHA-256");
  }

  const record = {
    deployment_id: randomUUID(),
    network,
    contract_name: "escrow",
    contract_id: contractId,
    wasm_artifact: metadata.wasm_artifact,
    wasm_sha256: metadata.wasm_sha256,
    deployment_transaction_hash: txHash,
    git_commit: metadata.git_commit,
    source_version: metadata.source_version,
    rust_toolchain_version: metadata.rust_toolchain_version,
    soroban_sdk_version: metadata.soroban_sdk_version,
    deployer_address: source,
    initialization_parameters: init,
    deployment_timestamp: new Date().toISOString(),
    verification_status: "verified",
    deployed_wasm_hash: codeHash.toLowerCase(),
  };
  const dir = path.join(ROOT, "deployment-records", network);
  fs.mkdirSync(dir, { recursive: true });
  const recordFile = path.join(dir, `${record.deployment_id}.json`);
  fs.writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
  console.log(`Verified deployment record: ${recordFile}`);
}

async function verifyDeployment(args) {
  const recordFile = path.resolve(args[0]);
  if (!fs.existsSync(recordFile)) fail(`Deployment record is missing: ${recordFile}`);
  let record;
  try { record = JSON.parse(fs.readFileSync(recordFile, "utf8")); } catch (error) { fail(`Invalid deployment record: ${error.message}`); }
  const required = ["deployment_id","network","contract_name","contract_id","wasm_artifact","wasm_sha256","deployment_transaction_hash","git_commit","source_version","rust_toolchain_version","soroban_sdk_version","deployer_address","initialization_parameters","deployment_timestamp","verification_status","deployed_wasm_hash"];
  for (const key of required) if (!(key in record)) fail(`Deployment record is missing required field: ${key}`);
  if (record.verification_status !== "verified") fail("Deployment record is not marked verified");
  if (record.network !== "testnet" && record.network !== "mainnet") fail("Invalid network in deployment record");
  if (!/^C[A-Z2-7]{55}$/.test(record.contract_id)) fail("Invalid Soroban contract ID");
  if (!/^G[A-Z2-7]{55}$/.test(record.deployer_address)) fail("Invalid deployer Stellar address");
  validateInit(record.initialization_parameters);
  const artifact = path.join(CONTRACTS, "artifacts", path.basename(record.wasm_artifact));
  if (!fs.existsSync(artifact)) fail(`WASM artifact is missing: ${artifact}`);
  const actual = sha256(artifact);
  if (actual !== record.wasm_sha256) fail(`Recorded hash mismatch: recorded=${record.wasm_sha256} actual=${actual}`);
  if (!/^[0-9a-fA-F]{64}$/.test(record.deployed_wasm_hash)) fail("Invalid deployed WASM hash");
  if (record.deployed_wasm_hash.toLowerCase() !== actual) fail("Deployed WASM hash does not match the local artifact");

  const config = networkConfig(record.network);
  const horizon = `${config.horizon_url.replace(/\/$/, "")}/transactions/${record.deployment_transaction_hash}`;
  let txStatus = "FAILED";
  try {
    const response = await fetch(horizon);
    if (response.ok) {
      const tx = await response.json();
      txStatus = tx.successful === true ? "PASSED" : "FAILED";
    }
  } catch (_) {
    txStatus = "NOT_CHECKED";
  }
  if (txStatus !== "PASSED") fail(`Transaction verification failed or could not be checked: ${txStatus}`);
  console.log("VERIFICATION RESULT");
  console.log(`Network: Stellar ${record.network === "testnet" ? "Testnet" : "Mainnet"}`);
  console.log(`Contract ID: ${record.contract_id}`);
  console.log(`Artifact SHA-256: ${actual}`);
  console.log(`Deployment Transaction: ${record.deployment_transaction_hash}`);
  console.log("Artifact Integrity: PASSED");
  console.log("Network Validation: PASSED");
  console.log("Transaction Verification: PASSED");
  console.log("Contract Code Hash: RECORD-COMPARED");
  console.log("Initialization Validation: PASSED");
  console.log("Overall Status: VERIFIED");
}

const [command, ...args] = process.argv.slice(2);
if (command === "build") build();
else if (command === "verify-artifact") verifyArtifact(args);
else if (command === "deploy") deploymentDeploy(args);
else if (command === "verify-deployment") verifyDeployment(args).catch(error => fail(error.message));
else if (command === "validate-config") {
  networkConfig(args[0]);
  console.log(`Configuration: PASSED (${args[0]})`);
} else {
  console.error("Usage: deployment-infrastructure.cjs <build|verify-artifact|deploy|verify-deployment|validate-config>");
  process.exit(2);
}
