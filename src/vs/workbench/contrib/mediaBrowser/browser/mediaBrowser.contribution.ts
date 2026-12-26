/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Javenly Innovations / Dylan Sharma. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/mediaBrowser.css';
import { addDisposableListener, append, clearNode, $ } from '../../../../base/browser/dom.js';
import { streamToBuffer, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IRequestService, asJson } from '../../../../platform/request/common/request.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewContainerExtensions, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';

export const MEDIA_BROWSER_VIEW_CONTAINER_ID = 'workbench.view.mediaBrowser';
export const MEDIA_BROWSER_VIEW_ID = 'workbench.view.mediaBrowser.list';

const PIXABAY_PROXY_URL = 'https://velocity-pixabay.javenly-617.workers.dev/';
const PIXABAY_HOME = 'https://pixabay.com/';

type PixabayImageType = 'all' | 'photo' | 'illustration' | 'vector';

interface IPixabayHit {
	readonly id: number;
	readonly tags: string;
	readonly user: string;
	readonly previewURL: string;
	readonly webformatURL: string;
	readonly largeImageURL?: string;
	readonly imageWidth: number;
	readonly imageHeight: number;
	readonly pageURL: string;
}

interface IPixabayResponse {
	readonly totalHits?: number;
	readonly hits?: readonly IPixabayHit[];
}

const mediaBrowserViewIcon = registerIcon('media-browser-view-icon', Codicon.fileMedia, localize('mediaBrowserViewIcon', "View icon of the Media Browser view."));

function slugify(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 32) || 'asset';
}

function getExtensionFromUrl(url: string): string {
	const clean = url.split('?')[0].toLowerCase();
	if (clean.endsWith('.png')) {
		return '.png';
	}
	if (clean.endsWith('.svg')) {
		return '.svg';
	}
	if (clean.endsWith('.webp')) {
		return '.webp';
	}
	return '.jpg';
}

class MediaBrowserViewPane extends ViewPane {

	private _searchInput!: HTMLInputElement;
	private _pillsEl!: HTMLElement;
	private _gridEl!: HTMLElement;

	private _imageType: PixabayImageType = 'all';
	private _results: IPixabayHit[] = [];
	private _loading = false;
	private _hasSearched = false;
	private _errorMessage: string | undefined;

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
		@IRequestService private readonly requestService: IRequestService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const root = append(container, $('.velocity-media-root'));
		const header = append(root, $('.velocity-media-header'));

		const searchRow = append(header, $('.velocity-media-row'));
		this._searchInput = append(searchRow, $('input.velocity-media-input', {
			type: 'text',
			placeholder: localize('media.searchPlaceholder', "Search Pixabay assets...")
		})) as HTMLInputElement;

		const searchBtn = append(searchRow, $('button.velocity-media-btn', { type: 'button' }, localize('media.search', "Search")));
		this._register(addDisposableListener(searchBtn, 'click', () => {
			void this.runSearch();
		}));
		this._register(addDisposableListener(this._searchInput, 'keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				void this.runSearch();
			}
		}));

		const pillsRow = append(header, $('.velocity-media-row'));
		this._pillsEl = append(pillsRow, $('.velocity-media-pills'));
		this.renderPills();

		this._gridEl = append(root, $('.velocity-media-grid'));
		this.renderGrid();

		// Required Pixabay attribution footer
		const footer = append(root, $('.velocity-media-footer'));
		append(footer, $('span', {}, localize('media.poweredBy', "Powered by ")));
		const pixLink = append(footer, $('button.velocity-media-link', { type: 'button' }, 'Pixabay'));
		this._register(addDisposableListener(pixLink, 'click', () => {
			void this.openerService.open(URI.parse(PIXABAY_HOME), { openExternal: true });
		}));
		append(footer, $('span', {}, localize('media.licenseNote', " (Pixabay Content License)")));
	}

	private renderPills(): void {
		clearNode(this._pillsEl);
		const types: Array<{ id: PixabayImageType; label: string }> = [
			{ id: 'all', label: localize('media.all', "All") },
			{ id: 'photo', label: localize('media.photos', "Photos") },
			{ id: 'illustration', label: localize('media.illustrations', "Art") },
			{ id: 'vector', label: localize('media.vectors', "Vectors") },
		];
		for (const t of types) {
			const pill = append(this._pillsEl, $('button.velocity-media-pill', { type: 'button' }, t.label));
			if (this._imageType === t.id) {
				pill.classList.add('active');
			}
			pill.addEventListener('click', () => {
				this._imageType = t.id;
				this.renderPills();
				if (this._searchInput.value.trim()) {
					void this.runSearch();
				}
			});
		}
	}

	private async runSearch(): Promise<void> {
		const query = this._searchInput.value.trim();
		if (!query) {
			return;
		}

		this._loading = true;
		this._hasSearched = true;
		this._errorMessage = undefined;
		this._results = [];
		this.renderGrid();

		const cts = new CancellationTokenSource();
		try {
			const url = `${PIXABAY_PROXY_URL}?q=${encodeURIComponent(query)}&image_type=${this._imageType}`;
			const res = await this.requestService.request({ type: 'GET', url, callSite: 'mediaBrowser.pixabay' }, cts.token);
			if (res.res.statusCode && res.res.statusCode >= 400) {
				throw new Error(localize('media.httpError', "Media search returned HTTP {0}.", res.res.statusCode));
			}
			const data = await asJson<IPixabayResponse>(res);
			this._results = [...(data?.hits ?? [])];
		} catch (error) {
			this._errorMessage = error instanceof Error ? error.message : String(error);
		} finally {
			cts.dispose();
			this._loading = false;
			this.renderGrid();
		}
	}

	private async saveAssetToProject(hit: IPixabayHit): Promise<void> {
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			this.notificationService.warn(localize('media.noWorkspace', "Open a folder or workspace first to save media assets into your project."));
			return;
		}

		const downloadUrl = hit.largeImageURL || hit.webformatURL;
		const ext = getExtensionFromUrl(downloadUrl);
		const firstTag = hit.tags.split(',')[0] ?? 'asset';
		const defaultPath = `assets/${slugify(firstTag)}-${hit.id}${ext}`;

		const relPath = await this.quickInputService.input({
			title: localize('media.saveTitle', "Save Pixabay Asset to Project"),
			value: defaultPath,
			placeHolder: 'assets/image.jpg',
			ignoreFocusLost: true
		});
		if (!relPath) {
			return;
		}

		const targetUri = URI.joinPath(folders[0].uri, relPath.trim());
		const cts = new CancellationTokenSource();
		try {
			const res = await this.requestService.request({ type: 'GET', url: downloadUrl, callSite: 'mediaBrowser.download' }, cts.token);
			if (res.res.statusCode && res.res.statusCode >= 400) {
				throw new Error(`HTTP ${res.res.statusCode}`);
			}
			const buf: VSBuffer = await streamToBuffer(res.stream);
			await this.fileService.writeFile(targetUri, buf);

			this.notificationService.notify({
				severity: Severity.Info,
				message: localize('media.saved', "Saved {0} (by {1} on Pixabay).", relPath.trim(), hit.user),
				actions: {
					primary: [{
						id: 'velocity.media.copyPath',
						label: localize('media.copyPath', "Copy Path"),
						tooltip: relPath.trim(),
						class: undefined,
						enabled: true,
						run: () => this.clipboardService.writeText(relPath.trim())
					}]
				}
			});
		} catch (error) {
			this.notificationService.error(localize('media.saveFailed', "Failed to download asset: {0}", error instanceof Error ? error.message : String(error)));
		} finally {
			cts.dispose();
		}
	}

	private renderGrid(): void {
		clearNode(this._gridEl);

		if (this._loading) {
			append(this._gridEl, $('.velocity-media-empty', {}, localize('media.loading', "Searching Pixabay...")));
			return;
		}

		if (this._errorMessage) {
			append(this._gridEl, $('.velocity-media-empty', {}, this._errorMessage));
			return;
		}

		if (!this._hasSearched) {
			append(this._gridEl, $('.velocity-media-empty', {},
				localize('media.intro', "Search royalty-free photos, illustrations, and vectors from Pixabay and save them straight into your project.")
			));
			return;
		}

		if (this._results.length === 0) {
			append(this._gridEl, $('.velocity-media-empty', {}, localize('media.noResults', "No assets found. Try another search term.")));
			return;
		}

		for (const hit of this._results) {
			const card = append(this._gridEl, $('.velocity-media-card'));
			const img = append(card, $('img.velocity-media-thumb', {
				src: hit.webformatURL || hit.previewURL,
				alt: hit.tags,
				loading: 'lazy'
			})) as HTMLImageElement;
			img.title = `${hit.tags} — ${hit.imageWidth}×${hit.imageHeight} by ${hit.user}`;

			const body = append(card, $('.velocity-media-card-body'));
			append(body, $('.velocity-media-meta', { title: `${hit.user} · ${hit.imageWidth}×${hit.imageHeight}` }, `${hit.user} · ${hit.imageWidth}×${hit.imageHeight}`));

			const saveBtn = append(body, $('button.velocity-media-save-btn', { type: 'button' }, localize('media.saveToProject', "Save to Project")));
			saveBtn.addEventListener('click', () => {
				void this.saveAssetToProject(hit);
			});
		}
	}
}

const viewContainerRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);
const viewContainer = viewContainerRegistry.registerViewContainer({
	id: MEDIA_BROWSER_VIEW_CONTAINER_ID,
	title: localize2('mediaBrowser.title', "Media"),
	icon: mediaBrowserViewIcon,
	order: 4.2,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [MEDIA_BROWSER_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: MEDIA_BROWSER_VIEW_CONTAINER_ID
}, ViewContainerLocation.Sidebar);

const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
viewsRegistry.registerViews([{
	id: MEDIA_BROWSER_VIEW_ID,
	name: localize2('mediaBrowser.viewName', "Pixabay Assets"),
	containerIcon: mediaBrowserViewIcon,
	canToggleVisibility: false,
	canMoveView: true,
	ctorDescriptor: new SyncDescriptor(MediaBrowserViewPane)
}], viewContainer);

registerAction2(class OpenMediaBrowserAction extends Action2 {
	constructor() {
		super({
			id: 'velocity.media.open',
			title: localize2('mediaBrowser.open', "Open Media Browser (Pixabay)"),
			category: localize2('mediaBrowser.category', "Velocity"),
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IViewsService).openView(MEDIA_BROWSER_VIEW_ID, true);
	}
});
