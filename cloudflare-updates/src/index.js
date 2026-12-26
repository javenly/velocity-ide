const GITHUB_REPO = 'javenly/velocity-ide';
const SUPPORTED_PLATFORMS = new Set(['win32-x64-user', 'win32-arm64-user']);
const SUPPORTED_QUALITY = 'stable';
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/;

function noUpdate() {
	return new Response(null, {
		status: 204,
		headers: {
			'Cache-Control': 'public, max-age=300'
		}
	});
}

function isValidManifest(meta) {
	if (!meta || typeof meta !== 'object') {
		return false;
	}
	if (typeof meta.version !== 'string' || !COMMIT_SHA_RE.test(meta.version)) {
		return false;
	}
	if (typeof meta.productVersion !== 'string' || meta.productVersion.trim().length === 0) {
		return false;
	}
	if (typeof meta.url !== 'string' || !meta.url.startsWith('https://')) {
		return false;
	}
	if (typeof meta.sha256hash !== 'string' || !SHA256_RE.test(meta.sha256hash)) {
		return false;
	}
	if (meta.timestamp !== undefined && (typeof meta.timestamp !== 'number' || !Number.isFinite(meta.timestamp))) {
		return false;
	}
	return true;
}

export default {
	async fetch(request) {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return new Response('Method Not Allowed', { status: 405 });
		}

		const url = new URL(request.url);
		// Expected route from abstractUpdateService.ts (createUpdateURL):
		// GET /api/update/{platform}/{quality}/{commit}?bg=true&u=none
		const match = /^\/api\/update\/([^/]+)\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
		if (!match) {
			return new Response('Not Found', { status: 404 });
		}

		const platform = decodeURIComponent(match[1]);
		const quality = decodeURIComponent(match[2]);
		const installedCommit = decodeURIComponent(match[3]).toLowerCase();

		if (!SUPPORTED_PLATFORMS.has(platform) || quality !== SUPPORTED_QUALITY) {
			return noUpdate();
		}
		const manifestAssetName = `update-${platform}.json`;

		try {
			const releaseRes = await fetch(
				`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
				{
					headers: {
						'Accept': 'application/vnd.github+json',
						'User-Agent': 'velocity-updates-worker'
					},
					cf: { cacheTtl: 300, cacheEverything: true }
				}
			);

			if (!releaseRes.ok) {
				// 404 = no published release yet; other codes = transient GitHub API failure
				return noUpdate();
			}

			let release;
			try {
				release = await releaseRes.json();
			} catch {
				return noUpdate();
			}

			const assets = Array.isArray(release?.assets) ? release.assets : [];
			const manifestAsset = assets.find(a => a?.name === manifestAssetName && typeof a?.browser_download_url === 'string');
			if (!manifestAsset) {
				return noUpdate();
			}

			const manifestRes = await fetch(manifestAsset.browser_download_url, {
				headers: { 'User-Agent': 'velocity-updates-worker' },
				cf: { cacheTtl: 300, cacheEverything: true }
			});
			if (!manifestRes.ok) {
				return noUpdate();
			}

			let rawMeta;
			try {
				rawMeta = await manifestRes.json();
			} catch {
				return noUpdate();
			}

			const normalizedMeta = {
				version: typeof rawMeta?.version === 'string' ? rawMeta.version.trim().toLowerCase() : '',
				productVersion: typeof rawMeta?.productVersion === 'string' ? rawMeta.productVersion.trim() : '',
				url: typeof rawMeta?.url === 'string' ? rawMeta.url.trim() : '',
				sha256hash: typeof rawMeta?.sha256hash === 'string' ? rawMeta.sha256hash.trim().toLowerCase() : '',
				timestamp: rawMeta?.timestamp
			};

			if (!isValidManifest(normalizedMeta)) {
				return noUpdate();
			}

			// Verify installer URL points to this repository's GitHub Releases
			if (!normalizedMeta.url.startsWith(`https://github.com/${GITHUB_REPO}/releases/download/`)) {
				return noUpdate();
			}

			if (normalizedMeta.version === installedCommit) {
				return noUpdate();
			}

			// Exact IUpdate schema expected by Win32UpdateService (src/vs/platform/update/common/update.ts)
			const payload = {
				version: normalizedMeta.version,
				productVersion: normalizedMeta.productVersion,
				url: normalizedMeta.url,
				sha256hash: normalizedMeta.sha256hash,
				...(normalizedMeta.timestamp !== undefined ? { timestamp: normalizedMeta.timestamp } : {})
			};

			return new Response(JSON.stringify(payload), {
				status: 200,
				headers: {
					'Content-Type': 'application/json; charset=utf-8',
					'Cache-Control': 'public, max-age=300'
				}
			});
		} catch {
			return noUpdate();
		}
	}
};
