/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Javenly Innovations / Dylan Sharma. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IRequestService, asJson } from '../../../../platform/request/common/request.js';

export type PackageManagerKind = 'npm' | 'pnpm' | 'yarn' | 'pip' | 'composer' | 'conan';

export interface IPackageEntry {
	readonly name: string;
	readonly version: string;
	readonly kind: 'dep' | 'dev';
	readonly manager: PackageManagerKind;
	readonly workspaceFolder: URI;
}

export interface IScriptEntry {
	readonly name: string;
	readonly command: string;
	readonly runCommand: string;
	readonly manager: PackageManagerKind;
	readonly workspaceFolder: URI;
}

export interface IPackageMetadata {
	readonly name: string;
	readonly latestVersion?: string;
	readonly description?: string;
	readonly license?: string;
	readonly homepage?: string;
}

export interface IDetectedManager {
	readonly id: PackageManagerKind;
	readonly label: string;
	readonly manifestFile: string;
	readonly workspaceFolder: URI;
	readonly packages: readonly IPackageEntry[];
	readonly scripts: readonly IScriptEntry[];
	readonly installCommand: (pkg: string) => string;
	readonly uninstallCommand: (pkg: string) => string;
	readonly updateCommand: (pkg: string) => string;
	readonly updateAllCommand: () => string;
	readonly auditCommand: () => string;
}

async function fileExists(fileService: IFileService, uri: URI): Promise<boolean> {
	try {
		return await fileService.exists(uri);
	} catch {
		return false;
	}
}

async function readText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		const content = await fileService.readFile(uri);
		return content.value.toString();
	} catch {
		return undefined;
	}
}

function parseNodeManifest(raw: string, manager: PackageManagerKind, folder: URI): { packages: IPackageEntry[]; scripts: IScriptEntry[] } {
	const packages: IPackageEntry[] = [];
	const scripts: IScriptEntry[] = [];
	try {
		const json = JSON.parse(raw) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
			scripts?: Record<string, string>;
		};
		for (const [name, version] of Object.entries(json.dependencies ?? {})) {
			packages.push({ name, version, kind: 'dep', manager, workspaceFolder: folder });
		}
		for (const [name, version] of Object.entries(json.devDependencies ?? {})) {
			packages.push({ name, version, kind: 'dev', manager, workspaceFolder: folder });
		}
		for (const [name, command] of Object.entries(json.scripts ?? {})) {
			const runCommand = manager === 'pnpm' ? `pnpm run ${name}` : manager === 'yarn' ? `yarn ${name}` : `npm run ${name}`;
			scripts.push({ name, command, runCommand, manager, workspaceFolder: folder });
		}
	} catch {
		// Invalid JSON — leave empty
	}
	return {
		packages: packages.sort((a, b) => a.name.localeCompare(b.name)),
		scripts: scripts.sort((a, b) => a.name.localeCompare(b.name))
	};
}

function parseRequirementsTxt(raw: string, folder: URI): IPackageEntry[] {
	const entries: IPackageEntry[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.split('#')[0].trim();
		if (!trimmed || trimmed.startsWith('-')) {
			continue;
		}
		const match = /^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*([=<>!~]=?.*)?$/.exec(trimmed);
		if (match) {
			entries.push({
				name: match[1],
				version: (match[2] ?? 'latest').trim(),
				kind: 'dep',
				manager: 'pip',
				workspaceFolder: folder
			});
		}
	}
	return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function parsePyprojectToml(raw: string, folder: URI): IPackageEntry[] {
	const entries: IPackageEntry[] = [];
	const depsMatch = /dependencies\s*=\s*\[([\s\S]*?)\]/.exec(raw);
	if (depsMatch) {
		for (const m of depsMatch[1].matchAll(/["']([^"']+)["']/g)) {
			const spec = m[1].trim();
			const parsed = /^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*([=<>!~]=?.*)?$/.exec(spec);
			if (parsed) {
				entries.push({
					name: parsed[1],
					version: (parsed[2] ?? 'latest').trim(),
					kind: 'dep',
					manager: 'pip',
					workspaceFolder: folder
				});
			}
		}
	}
	return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function parseComposerJson(raw: string, folder: URI): { packages: IPackageEntry[]; scripts: IScriptEntry[] } {
	const packages: IPackageEntry[] = [];
	const scripts: IScriptEntry[] = [];
	try {
		const json = JSON.parse(raw) as {
			require?: Record<string, string>;
			'require-dev'?: Record<string, string>;
			scripts?: Record<string, string | string[]>;
		};
		for (const [name, version] of Object.entries(json.require ?? {})) {
			if (name === 'php' || name.startsWith('ext-')) {
				continue;
			}
			packages.push({ name, version, kind: 'dep', manager: 'composer', workspaceFolder: folder });
		}
		for (const [name, version] of Object.entries(json['require-dev'] ?? {})) {
			packages.push({ name, version, kind: 'dev', manager: 'composer', workspaceFolder: folder });
		}
		for (const [name, command] of Object.entries(json.scripts ?? {})) {
			const cmdText = Array.isArray(command) ? command.join(' && ') : String(command);
			scripts.push({ name, command: cmdText, runCommand: `composer run ${name}`, manager: 'composer', workspaceFolder: folder });
		}
	} catch {
		// Invalid JSON
	}
	return {
		packages: packages.sort((a, b) => a.name.localeCompare(b.name)),
		scripts: scripts.sort((a, b) => a.name.localeCompare(b.name))
	};
}

function parseConanFileTxt(raw: string, folder: URI): IPackageEntry[] {
	const entries: IPackageEntry[] = [];
	let inRequires = false;
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.split('#')[0].trim();
		if (!trimmed) {
			continue;
		}
		if (trimmed.startsWith('[')) {
			inRequires = trimmed.toLowerCase() === '[requires]';
			continue;
		}
		if (inRequires) {
			const slashIdx = trimmed.indexOf('/');
			entries.push({
				name: slashIdx > 0 ? trimmed.slice(0, slashIdx) : trimmed,
				version: slashIdx > 0 ? trimmed.slice(slashIdx + 1) : 'latest',
				kind: 'dep',
				manager: 'conan',
				workspaceFolder: folder
			});
		}
	}
	return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function parseConanFilePy(raw: string, folder: URI): IPackageEntry[] {
	const entries: IPackageEntry[] = [];
	for (const m of raw.matchAll(/self\.requires\(\s*["']([^"']+)["']/g)) {
		const spec = m[1].trim();
		const slashIdx = spec.indexOf('/');
		entries.push({
			name: slashIdx > 0 ? spec.slice(0, slashIdx) : spec,
			version: slashIdx > 0 ? spec.slice(slashIdx + 1) : 'latest',
			kind: 'dep',
			manager: 'conan',
			workspaceFolder: folder
		});
	}
	return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchPackageMetadata(
	requestService: IRequestService,
	manager: PackageManagerKind,
	name: string,
	token: CancellationToken
): Promise<IPackageMetadata | undefined> {
	try {
		if (manager === 'npm' || manager === 'pnpm' || manager === 'yarn') {
			const res = await requestService.request({
				type: 'GET',
				url: `https://registry.npmjs.org/${encodeURIComponent(name)}/latest`,
				callSite: 'packageManager.meta'
			}, token);
			const data = await asJson<{ version?: string; description?: string; license?: string | { type?: string }; homepage?: string }>(res);
			if (!data) {
				return undefined;
			}
			const license = typeof data.license === 'string' ? data.license : data.license?.type;
			return { name, latestVersion: data.version, description: data.description, license, homepage: data.homepage };
		}
		if (manager === 'pip') {
			const cleanName = name.split('[')[0];
			const res = await requestService.request({
				type: 'GET',
				url: `https://pypi.org/pypi/${encodeURIComponent(cleanName)}/json`,
				callSite: 'packageManager.meta'
			}, token);
			const data = await asJson<{ info?: { version?: string; summary?: string; license?: string; home_page?: string } }>(res);
			if (!data?.info) {
				return undefined;
			}
			return { name, latestVersion: data.info.version, description: data.info.summary, license: data.info.license, homepage: data.info.home_page };
		}
		if (manager === 'composer') {
			const res = await requestService.request({
				type: 'GET',
				url: `https://repo.packagist.org/p2/${name}.json`,
				callSite: 'packageManager.meta'
			}, token);
			const data = await asJson<{ packages?: Record<string, Array<{ version?: string; description?: string; license?: string[]; homepage?: string }>> }>(res);
			const first = data?.packages?.[name]?.[0];
			if (!first) {
				return undefined;
			}
			return { name, latestVersion: first.version, description: first.description, license: first.license?.join(', '), homepage: first.homepage };
		}
	} catch {
		return undefined;
	}
	return undefined;
}

export async function searchRegistryPackages(
	requestService: IRequestService,
	manager: PackageManagerKind,
	query: string,
	token: CancellationToken
): Promise<IPackageMetadata[]> {
	try {
		if (manager === 'npm' || manager === 'pnpm' || manager === 'yarn') {
			const res = await requestService.request({
				type: 'GET',
				url: `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=10`,
				callSite: 'packageManager.search'
			}, token);
			const data = await asJson<{ objects?: Array<{ package?: { name?: string; version?: string; description?: string; links?: { homepage?: string } } }> }>(res);
			return (data?.objects ?? [])
				.map(o => o.package)
				.filter((p): p is NonNullable<typeof p> & { name: string } => Boolean(p?.name))
				.map(p => ({ name: p.name, latestVersion: p.version, description: p.description, homepage: p.links?.homepage }));
		}
		if (manager === 'pip') {
			const meta = await fetchPackageMetadata(requestService, 'pip', query, token);
			return meta ? [meta] : [];
		}
		if (manager === 'composer') {
			const res = await requestService.request({
				type: 'GET',
				url: `https://packagist.org/search.json?q=${encodeURIComponent(query)}&per_page=10`,
				callSite: 'packageManager.search'
			}, token);
			const data = await asJson<{ results?: Array<{ name?: string; description?: string; url?: string }> }>(res);
			return (data?.results ?? [])
				.filter((r): r is NonNullable<typeof r> & { name: string } => Boolean(r?.name))
				.map(r => ({ name: r.name, description: r.description, homepage: r.url }));
		}
	} catch {
		return [];
	}
	return [];
}

export async function scanWorkspacePackageManagers(
	fileService: IFileService,
	folders: readonly URI[]
): Promise<IDetectedManager[]> {
	const detected: IDetectedManager[] = [];

	for (const folder of folders) {
		const pkgJsonUri = URI.joinPath(folder, 'package.json');
		if (await fileExists(fileService, pkgJsonUri)) {
			const raw = await readText(fileService, pkgJsonUri) ?? '';
			const hasPnpm = await fileExists(fileService, URI.joinPath(folder, 'pnpm-lock.yaml'));
			const hasYarn = await fileExists(fileService, URI.joinPath(folder, 'yarn.lock'));

			if (hasPnpm) {
				const parsed = parseNodeManifest(raw, 'pnpm', folder);
				detected.push({
					id: 'pnpm',
					label: 'pnpm',
					manifestFile: 'package.json',
					workspaceFolder: folder,
					packages: parsed.packages,
					scripts: parsed.scripts,
					installCommand: pkg => `pnpm add ${pkg}`,
					uninstallCommand: pkg => `pnpm remove ${pkg}`,
					updateCommand: pkg => `pnpm update ${pkg}`,
					updateAllCommand: () => 'pnpm update',
					auditCommand: () => 'pnpm audit'
				});
			} else if (hasYarn) {
				const parsed = parseNodeManifest(raw, 'yarn', folder);
				detected.push({
					id: 'yarn',
					label: 'Yarn',
					manifestFile: 'package.json',
					workspaceFolder: folder,
					packages: parsed.packages,
					scripts: parsed.scripts,
					installCommand: pkg => `yarn add ${pkg}`,
					uninstallCommand: pkg => `yarn remove ${pkg}`,
					updateCommand: pkg => `yarn upgrade ${pkg}`,
					updateAllCommand: () => 'yarn upgrade',
					auditCommand: () => 'yarn audit'
				});
			} else {
				const parsed = parseNodeManifest(raw, 'npm', folder);
				detected.push({
					id: 'npm',
					label: 'npm',
					manifestFile: 'package.json',
					workspaceFolder: folder,
					packages: parsed.packages,
					scripts: parsed.scripts,
					installCommand: pkg => `npm install ${pkg}`,
					uninstallCommand: pkg => `npm uninstall ${pkg}`,
					updateCommand: pkg => `npm update ${pkg}`,
					updateAllCommand: () => 'npm update',
					auditCommand: () => 'npm audit'
				});
			}
		}

		// pip (Python)
		const reqUri = URI.joinPath(folder, 'requirements.txt');
		const pyprojectUri = URI.joinPath(folder, 'pyproject.toml');
		if (await fileExists(fileService, reqUri)) {
			const raw = await readText(fileService, reqUri) ?? '';
			detected.push({
				id: 'pip',
				label: 'pip',
				manifestFile: 'requirements.txt',
				workspaceFolder: folder,
				packages: parseRequirementsTxt(raw, folder),
				scripts: [],
				installCommand: pkg => `pip install ${pkg}`,
				uninstallCommand: pkg => `pip uninstall -y ${pkg}`,
				updateCommand: pkg => `pip install --upgrade ${pkg}`,
				updateAllCommand: () => 'pip list --outdated',
				auditCommand: () => 'pip-audit'
			});
		} else if (await fileExists(fileService, pyprojectUri)) {
			const raw = await readText(fileService, pyprojectUri) ?? '';
			detected.push({
				id: 'pip',
				label: 'pip',
				manifestFile: 'pyproject.toml',
				workspaceFolder: folder,
				packages: parsePyprojectToml(raw, folder),
				scripts: [],
				installCommand: pkg => `pip install ${pkg}`,
				uninstallCommand: pkg => `pip uninstall -y ${pkg}`,
				updateCommand: pkg => `pip install --upgrade ${pkg}`,
				updateAllCommand: () => 'pip list --outdated',
				auditCommand: () => 'pip-audit'
			});
		}

		// Composer (PHP)
		const composerUri = URI.joinPath(folder, 'composer.json');
		if (await fileExists(fileService, composerUri)) {
			const raw = await readText(fileService, composerUri) ?? '';
			const parsed = parseComposerJson(raw, folder);
			detected.push({
				id: 'composer',
				label: 'Composer',
				manifestFile: 'composer.json',
				workspaceFolder: folder,
				packages: parsed.packages,
				scripts: parsed.scripts,
				installCommand: pkg => `composer require ${pkg}`,
				uninstallCommand: pkg => `composer remove ${pkg}`,
				updateCommand: pkg => `composer update ${pkg}`,
				updateAllCommand: () => 'composer update',
				auditCommand: () => 'composer audit'
			});
		}

		// Conan (C/C++)
		const conanTxtUri = URI.joinPath(folder, 'conanfile.txt');
		const conanPyUri = URI.joinPath(folder, 'conanfile.py');
		if (await fileExists(fileService, conanTxtUri)) {
			const raw = await readText(fileService, conanTxtUri) ?? '';
			detected.push({
				id: 'conan',
				label: 'Conan',
				manifestFile: 'conanfile.txt',
				workspaceFolder: folder,
				packages: parseConanFileTxt(raw, folder),
				scripts: [],
				installCommand: pkg => `conan install --requires=${pkg} --build=missing`,
				uninstallCommand: pkg => `conan remove ${pkg} -c`,
				updateCommand: pkg => `conan install --requires=${pkg} --update --build=missing`,
				updateAllCommand: () => 'conan install . --update --build=missing',
				auditCommand: () => 'conan list "*"'
			});
		} else if (await fileExists(fileService, conanPyUri)) {
			const raw = await readText(fileService, conanPyUri) ?? '';
			detected.push({
				id: 'conan',
				label: 'Conan',
				manifestFile: 'conanfile.py',
				workspaceFolder: folder,
				packages: parseConanFilePy(raw, folder),
				scripts: [],
				installCommand: pkg => `conan install --requires=${pkg} --build=missing`,
				uninstallCommand: pkg => `conan remove ${pkg} -c`,
				updateCommand: pkg => `conan install --requires=${pkg} --update --build=missing`,
				updateAllCommand: () => 'conan install . --update --build=missing',
				auditCommand: () => 'conan list "*"'
			});
		}
	}

	return detected;
}
