import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GITHUB_REPO = 'javenly/velocity-ide';
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--installer' && argv[i + 1]) {
			args.installer = argv[++i];
		} else if (arg === '--tag' && argv[i + 1]) {
			args.tag = argv[++i];
		} else if (arg === '--out' && argv[i + 1]) {
			args.out = argv[++i];
		} else if (arg === '--commit' && argv[i + 1]) {
			args.commit = argv[++i];
		} else if (arg === '--asset-name' && argv[i + 1]) {
			args.assetName = argv[++i];
		} else if (arg === '--arch' && argv[i + 1]) {
			args.arch = argv[++i];
		}
	}
	return args;
}

function getCommitSha(explicitCommit) {
	const candidate = explicitCommit || process.env.BUILD_SOURCEVERSION || execFileSync('git', ['rev-parse', 'HEAD'], {
		cwd: repoRoot,
		encoding: 'utf8'
	}).trim();

	if (!COMMIT_SHA_RE.test(candidate)) {
		throw new Error(`Invalid commit SHA: "${candidate}". Expected a full 40-character hex commit SHA.`);
	}
	return candidate.toLowerCase();
}

function getProductVersion() {
	const pkgPath = path.join(repoRoot, 'package.json');
	const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
	if (typeof pkg.version !== 'string' || pkg.version.trim().length === 0) {
		throw new Error(`Could not read a valid "version" from ${pkgPath}`);
	}
	return pkg.version.trim();
}

function computeSha256(filePath) {
	return new Promise((resolve, reject) => {
		const hash = createHash('sha256');
		const stream = createReadStream(filePath);
		stream.on('data', chunk => hash.update(chunk));
		stream.on('error', reject);
		stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
	});
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const arch = args.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
	const manifestFilename = `update-win32-${arch}-user.json`;
	const installerPath = path.resolve(
		repoRoot,
		args.installer || path.join('.build', `win32-${arch}`, 'user-setup', 'VelocitySetup.exe')
	);

	if (!existsSync(installerPath)) {
		throw new Error(
			`Installer not found at: ${installerPath}\n` +
			`Build it first or pass --installer <path-to-installer.exe>.`
		);
	}

	const version = getCommitSha(args.commit);
	const productVersion = getProductVersion();
	const tag = args.tag || `v${productVersion}`;
	const assetName = args.assetName || path.basename(installerPath);
	const sha256hash = await computeSha256(installerPath);
	const timestamp = Date.now();
	const downloadUrl = `https://github.com/${GITHUB_REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;

	const manifest = {
		version,
		productVersion,
		url: downloadUrl,
		sha256hash,
		timestamp
	};

	const outputPath = path.resolve(
		repoRoot,
		args.out || path.join(path.dirname(installerPath), manifestFilename)
	);

	writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
	console.log(`Generated ${outputPath}`);
	console.log(JSON.stringify(manifest, null, 2));
}

main().catch(err => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});
