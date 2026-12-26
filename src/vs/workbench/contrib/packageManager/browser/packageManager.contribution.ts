/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Javenly Innovations / Dylan Sharma. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/packageManager.css';
import { addDisposableListener, append, clearNode, $ } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import {
	fetchPackageMetadata,
	IDetectedManager,
	IPackageMetadata,
	PackageManagerKind,
	scanWorkspacePackageManagers,
	searchRegistryPackages
} from './packageManagerScanner.js';

export const PACKAGE_MANAGER_VIEW_CONTAINER_ID = 'workbench.view.packageManager';
export const PACKAGE_MANAGER_VIEW_ID = 'workbench.view.packageManager.list';

const packageManagerViewIcon = registerIcon('package-manager-view-icon', Codicon.package, localize('packageManagerViewIcon', "View icon of the Package Manager view."));

const TILE_TEXT: Record<PackageManagerKind, string> = {
	pnpm: 'PN',
	npm: 'NP',
	yarn: 'YN',
	pip: 'PY',
	composer: 'CP',
	conan: 'CN'
};

class PackageManagerViewPane extends ViewPane {

	private _root!: HTMLElement;
	private _pillsEl!: HTMLElement;
	private _searchInput!: HTMLInputElement;
	private _installInput!: HTMLInputElement;
	private _listEl!: HTMLElement;

	private _managers: IDetectedManager[] = [];
	private _activeFilter: PackageManagerKind | 'all' = 'all';
	private _searchQuery = '';
	private _expandedKey: string | undefined;
	private _metaCache = new Map<string, IPackageMetadata | null>();
	private _registryResults: IPackageMetadata[] = [];
	private _registryLoading = false;
	private _registryQuery = '';

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IRequestService private readonly requestService: IRequestService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => {
			void this.refresh();
		}));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		this._root = append(container, $('.velocity-pkg-manager'));
		const header = append(this._root, $('.velocity-pkg-header'));

		// Search / Registry search bar
		const searchRow = append(header, $('.velocity-pkg-row-controls'));
		this._searchInput = append(searchRow, $('input.velocity-pkg-input', {
			type: 'text',
			placeholder: localize('pkg.searchPlaceholder', "Search Packages or Registry...")
		})) as HTMLInputElement;
		this._register(addDisposableListener(this._searchInput, 'input', () => {
			this._searchQuery = this._searchInput.value.trim().toLowerCase();
			if (!this._searchQuery) {
				this._registryResults = [];
				this._registryQuery = '';
			}
			this.renderList();
		}));

		const registryBtn = append(searchRow, $('button.velocity-pkg-btn.secondary', {
			type: 'button',
			title: localize('pkg.searchRegistryTitle', "Search online package registry")
		}, localize('pkg.registryBtn', "Registry")));
		this._register(addDisposableListener(registryBtn, 'click', () => {
			void this.searchRegistry();
		}));
		this._register(addDisposableListener(this._searchInput, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' && this._searchInput.value.trim()) {
				void this.searchRegistry();
			}
		}));

		// Install bar
		const installRow = append(header, $('.velocity-pkg-row-controls'));
		this._installInput = append(installRow, $('input.velocity-pkg-input', {
			type: 'text',
			placeholder: localize('pkg.installPlaceholder', "Add package (e.g. lodash)")
		})) as HTMLInputElement;
		const installBtn = append(installRow, $('button.velocity-pkg-btn', {
			type: 'button'
		}, localize('pkg.installBtn', "Install")));

		const runInstall = () => {
			const pkg = this._installInput.value.trim();
			if (!pkg) {
				return;
			}
			const target = this.getTargetManager();
			if (!target) {
				return;
			}
			this._installInput.value = '';
			void this.runInTerminal(target, target.installCommand(pkg));
		};

		this._register(addDisposableListener(installBtn, 'click', runInstall));
		this._register(addDisposableListener(this._installInput, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				runInstall();
			}
		}));

		this._pillsEl = append(header, $('.velocity-pkg-pills'));
		this._listEl = append(this._root, $('.velocity-pkg-list'));
		void this.refresh();
	}

	private getTargetManager(): IDetectedManager | undefined {
		if (this._activeFilter !== 'all') {
			return this._managers.find(m => m.id === this._activeFilter) ?? this._managers[0];
		}
		return this._managers[0];
	}

	private async runInTerminal(manager: IDetectedManager, command: string): Promise<void> {
		const terminal = await this.terminalService.createTerminal({
			config: { name: `Package Manager (${manager.label})` },
			cwd: manager.workspaceFolder
		});
		this.terminalService.setActiveInstance(terminal);
		await this.terminalService.revealActiveTerminal();
		await terminal.sendText(command, true);
	}

	private async searchRegistry(): Promise<void> {
		const query = this._searchInput.value.trim();
		const target = this.getTargetManager();
		if (!query || !target) {
			return;
		}
		this._registryLoading = true;
		this._registryQuery = query;
		this.renderList();

		const cts = new CancellationTokenSource();
		try {
			this._registryResults = await searchRegistryPackages(this.requestService, target.id, query, cts.token);
		} finally {
			cts.dispose();
			this._registryLoading = false;
			this.renderList();
		}
	}

	private async inspectPackage(manager: PackageManagerKind, name: string): Promise<void> {
		const key = `${manager}:${name}`;
		if (this._expandedKey === key) {
			this._expandedKey = undefined;
			this.renderList();
			return;
		}
		this._expandedKey = key;
		this.renderList();

		if (!this._metaCache.has(key)) {
			const cts = new CancellationTokenSource();
			try {
				const meta = await fetchPackageMetadata(this.requestService, manager, name, cts.token);
				this._metaCache.set(key, meta ?? null);
			} finally {
				cts.dispose();
				if (this._expandedKey === key) {
					this.renderList();
				}
			}
		}
	}

	async refresh(): Promise<void> {
		const folders = this.workspaceContextService.getWorkspace().folders.map(f => f.uri);
		this._managers = folders.length > 0 ? await scanWorkspacePackageManagers(this.fileService, folders) : [];

		if (this._activeFilter !== 'all' && !this._managers.some(m => m.id === this._activeFilter)) {
			this._activeFilter = 'all';
		}

		this.renderPills();
		this.renderList();
	}

	private renderPills(): void {
		if (!this._pillsEl) {
			return;
		}
		clearNode(this._pillsEl);
		if (this._managers.length === 0) {
			return;
		}

		const total = this._managers.reduce((acc, m) => acc + m.packages.length, 0);
		this.addPill('all', localize('pkg.all', "All"), total);

		const seen = new Map<PackageManagerKind, { label: string; count: number }>();
		for (const m of this._managers) {
			const existing = seen.get(m.id);
			if (existing) {
				existing.count += m.packages.length;
			} else {
				seen.set(m.id, { label: m.label, count: m.packages.length });
			}
		}
		for (const [id, info] of seen) {
			this.addPill(id, info.label, info.count);
		}
	}

	private addPill(id: PackageManagerKind | 'all', label: string, count: number): void {
		const pill = append(this._pillsEl, $('button.velocity-pkg-pill', { type: 'button' },
			$('span', {}, label),
			$('span.velocity-pkg-pill-count', {}, String(count))
		));
		if (this._activeFilter === id) {
			pill.classList.add('active');
		}
		pill.addEventListener('click', () => {
			this._activeFilter = id;
			this.renderPills();
			this.renderList();
		});
	}

	private renderList(): void {
		if (!this._listEl) {
			return;
		}
		clearNode(this._listEl);

		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			append(this._listEl, $('.velocity-pkg-empty', {},
				localize('pkg.noFolder', "Open a folder or workspace to detect npm, pnpm, Yarn, pip, Composer, or Conan packages.")
			));
			return;
		}

		if (this._managers.length === 0) {
			append(this._listEl, $('.velocity-pkg-empty', {},
				localize('pkg.noneDetected', "No package managers detected in this workspace.\nSupported: npm, pnpm, Yarn, pip, Composer, Conan.")
			));
			return;
		}

		// Registry search results section
		const target = this.getTargetManager();
		if (target && (this._registryLoading || this._registryResults.length > 0)) {
			const regHeader = append(this._listEl, $('.velocity-pkg-section-title'));
			append(regHeader, $('span', {}, `${target.label} Registry · "${this._registryQuery}"`));
			append(regHeader, $('span.velocity-pkg-count-badge', {}, this._registryLoading ? '…' : String(this._registryResults.length)));

			if (this._registryLoading) {
				append(this._listEl, $('.velocity-pkg-empty', {}, localize('pkg.searchingRegistry', "Searching registry...")));
			} else {
				for (const result of this._registryResults) {
					const row = append(this._listEl, $('.velocity-pkg-item'));
					const topRow = append(row, $('.velocity-pkg-item-row'));
					const tile = append(topRow, $('.velocity-pkg-icon-tile', {}, TILE_TEXT[target.id]));
					tile.classList.add(target.id);

					const body = append(topRow, $('.velocity-pkg-item-body'));
					const top = append(body, $('.velocity-pkg-item-top'));
					append(top, $('.velocity-pkg-item-name', { title: result.name }, result.name));
					if (result.latestVersion) {
						append(top, $('.velocity-pkg-item-version', {}, result.latestVersion));
					}

					const bottom = append(body, $('.velocity-pkg-item-bottom'));
					append(bottom, $('.velocity-pkg-item-desc', { title: result.description ?? '' }, result.description ?? localize('pkg.noDesc', "Registry package")));
					const installBtn = append(bottom, $('button.velocity-pkg-action-pill.primary', { type: 'button' }, localize('pkg.installAction', "Install")));
					installBtn.addEventListener('click', (e) => {
						e.stopPropagation();
						void this.runInTerminal(target, target.installCommand(result.name));
					});
				}
			}
		}

		const visibleManagers = this._activeFilter === 'all'
			? this._managers
			: this._managers.filter(m => m.id === this._activeFilter);

		for (const manager of visibleManagers) {
			// Scripts section
			if (manager.scripts.length > 0 && !this._searchQuery) {
				const scriptsHeader = append(this._listEl, $('.velocity-pkg-section-title'));
				append(scriptsHeader, $('span', {}, `${manager.label} Scripts`));
				append(scriptsHeader, $('span.velocity-pkg-count-badge', {}, String(manager.scripts.length)));

				for (const script of manager.scripts.slice(0, 12)) {
					const row = append(this._listEl, $('.velocity-pkg-item'));
					const topRow = append(row, $('.velocity-pkg-item-row'));
					const tile = append(topRow, $('.velocity-pkg-icon-tile.script', {}, '▶'));
					tile.title = script.runCommand;

					const body = append(topRow, $('.velocity-pkg-item-body'));
					const top = append(body, $('.velocity-pkg-item-top'));
					append(top, $('.velocity-pkg-item-name', { title: script.name }, script.name));

					const bottom = append(body, $('.velocity-pkg-item-bottom'));
					append(bottom, $('.velocity-pkg-item-desc', { title: script.command }, script.command));
					const runBtn = append(bottom, $('button.velocity-pkg-action-pill.primary', { type: 'button' }, localize('pkg.run', "Run")));
					runBtn.addEventListener('click', (e) => {
						e.stopPropagation();
						void this.runInTerminal(manager, script.runCommand);
					});
				}
			}

			// Installed packages section
			const filtered = this._searchQuery
				? manager.packages.filter(p => p.name.toLowerCase().includes(this._searchQuery))
				: manager.packages;

			const sectionHeader = append(this._listEl, $('.velocity-pkg-section-title'));
			append(sectionHeader, $('span', {}, `${manager.label} · ${manager.manifestFile}`));

			const headerActions = append(sectionHeader, $('.velocity-pkg-section-actions'));
			const updateAllBtn = append(headerActions, $('button.velocity-pkg-mini-btn', {
				type: 'button',
				title: manager.updateAllCommand()
			}, localize('pkg.updateAll', "Update All")));
			updateAllBtn.addEventListener('click', () => {
				void this.runInTerminal(manager, manager.updateAllCommand());
			});

			const auditBtn = append(headerActions, $('button.velocity-pkg-mini-btn.audit', {
				type: 'button',
				title: manager.auditCommand()
			}, localize('pkg.audit', "Audit")));
			auditBtn.addEventListener('click', () => {
				void this.runInTerminal(manager, manager.auditCommand());
			});

			append(headerActions, $('span.velocity-pkg-count-badge', {}, `${filtered.length}`));

			if (filtered.length === 0) {
				append(this._listEl, $('.velocity-pkg-empty', {},
					this._searchQuery
						? localize('pkg.noMatch', "No installed packages match your filter. Press Enter or click Registry to search online.")
						: localize('pkg.emptyManifest', "No dependencies listed yet.")
				));
				continue;
			}

			for (const pkg of filtered) {
				const key = `${manager.id}:${pkg.name}`;
				const isExpanded = this._expandedKey === key;
				const row = append(this._listEl, $('.velocity-pkg-item'));
				if (isExpanded) {
					row.classList.add('expanded');
				}
				row.addEventListener('click', () => {
					void this.inspectPackage(manager.id, pkg.name);
				});

				const topRow = append(row, $('.velocity-pkg-item-row'));
				const tile = append(topRow, $('.velocity-pkg-icon-tile', {}, TILE_TEXT[manager.id]));
				tile.classList.add(manager.id);

				const body = append(topRow, $('.velocity-pkg-item-body'));
				const top = append(body, $('.velocity-pkg-item-top'));
				append(top, $('.velocity-pkg-item-name', { title: pkg.name }, pkg.name));
				append(top, $('.velocity-pkg-item-version', {}, pkg.version));

				const bottom = append(body, $('.velocity-pkg-item-bottom'));
				append(bottom, $('.velocity-pkg-item-desc', {}, pkg.kind === 'dev' ? `${manager.label} · devDependency` : `${manager.label} · dependency`));

				const actions = append(bottom, $('.velocity-pkg-row-actions'));
				const updateBtn = append(actions, $('button.velocity-pkg-action-pill.update', {
					type: 'button',
					title: localize('pkg.updateTitle', "Update {0}", pkg.name)
				}, '↑'));
				updateBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					void this.runInTerminal(manager, manager.updateCommand(pkg.name));
				});

				const removeBtn = append(actions, $('button.velocity-pkg-action-pill.danger', {
					type: 'button',
					title: localize('pkg.uninstallTitle', "Uninstall {0}", pkg.name)
				}, localize('pkg.uninstall', "Uninstall")));
				removeBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					void this.runInTerminal(manager, manager.uninstallCommand(pkg.name));
				});

				// Expandable Package Inspector
				if (isExpanded) {
					const inspector = append(row, $('.velocity-pkg-inspector'));
					inspector.addEventListener('click', e => e.stopPropagation());

					if (!this._metaCache.has(key)) {
						append(inspector, $('.velocity-pkg-inspector-desc', {}, localize('pkg.loadingMeta', "Loading package details from registry...")));
					} else {
						const meta = this._metaCache.get(key);
						if (!meta) {
							append(inspector, $('.velocity-pkg-inspector-desc', {}, localize('pkg.noMeta', "No additional registry details available for this package.")));
						} else {
							if (meta.description) {
								append(inspector, $('.velocity-pkg-inspector-desc', {}, meta.description));
							}
							const metaRow = append(inspector, $('.velocity-pkg-inspector-meta'));
							if (meta.latestVersion) {
								append(metaRow, $('span', {}, `Latest: ${meta.latestVersion}`));
							}
							if (meta.license) {
								append(metaRow, $('span', {}, `License: ${meta.license}`));
							}
							if (meta.homepage) {
								const link = append(inspector, $('button.velocity-pkg-inspector-link', { type: 'button' }, meta.homepage));
								link.addEventListener('click', () => {
									void this.openerService.open(URI.parse(meta.homepage!), { openExternal: true });
								});
							}
						}
					}
				}
			}
		}
	}
}

const viewContainerRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const viewContainer = viewContainerRegistry.registerViewContainer({
	id: PACKAGE_MANAGER_VIEW_CONTAINER_ID,
	title: localize2('packageManager.title', "Package Manager"),
	icon: packageManagerViewIcon,
	order: 3.5,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [PACKAGE_MANAGER_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: PACKAGE_MANAGER_VIEW_CONTAINER_ID
}, ViewContainerLocation.Sidebar);

const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
viewsRegistry.registerViews([{
	id: PACKAGE_MANAGER_VIEW_ID,
	name: localize2('packageManager.viewName', "Packages"),
	containerIcon: packageManagerViewIcon,
	canToggleVisibility: false,
	canMoveView: true,
	ctorDescriptor: new SyncDescriptor(PackageManagerViewPane)
}], viewContainer);

registerAction2(class RefreshPackageManagerAction extends Action2 {
	constructor() {
		super({
			id: 'velocity.packageManager.refresh',
			title: localize2('packageManager.refresh', "Refresh"),
			category: localize2('packageManager.category', "Package Manager"),
			icon: Codicon.refresh,
			f1: true,
			menu: [{
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.equals('view', PACKAGE_MANAGER_VIEW_ID),
				group: 'navigation',
				order: 1
			}]
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		const view = await viewsService.openView<PackageManagerViewPane>(PACKAGE_MANAGER_VIEW_ID, false);
		await view?.refresh();
	}
});
