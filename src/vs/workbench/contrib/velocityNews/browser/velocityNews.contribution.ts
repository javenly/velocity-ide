/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Javenly Innovations / Dylan Sharma. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IRequestService, asJson } from '../../../../platform/request/common/request.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';

const SEEN_NEWS_STORAGE_KEY = 'velocity.news.seenIds';
const DEFAULT_FEED_URL = 'https://raw.githubusercontent.com/javenly/velocity/main/news.json';

interface IVelocityNewsItem {
	readonly id: string;
	readonly title?: string;
	readonly message: string;
	readonly severity?: 'info' | 'warning' | 'error';
	readonly url?: string;
	readonly date?: string;
}

interface IVelocityNewsFeed {
	readonly items?: readonly IVelocityNewsItem[];
}

function getSeverity(severity?: string): Severity {
	switch (severity) {
		case 'warning':
			return Severity.Warning;
		case 'error':
			return Severity.Error;
		default:
			return Severity.Info;
	}
}

function loadSeenIds(storageService: IStorageService): Set<string> {
	const raw = storageService.get(SEEN_NEWS_STORAGE_KEY, StorageScope.APPLICATION);
	if (!raw) {
		return new Set<string>();
	}
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? new Set<string>(parsed.filter((v): v is string => typeof v === 'string')) : new Set<string>();
	} catch {
		return new Set<string>();
	}
}

function saveSeenIds(storageService: IStorageService, seen: Set<string>): void {
	storageService.store(SEEN_NEWS_STORAGE_KEY, JSON.stringify([...seen]), StorageScope.APPLICATION, StorageTarget.USER);
}

async function fetchAndShowVelocityNews(
	requestService: IRequestService,
	configurationService: IConfigurationService,
	storageService: IStorageService,
	notificationService: INotificationService,
	openerService: IOpenerService,
	logService: ILogService,
	token: CancellationToken,
	forceShow: boolean
): Promise<void> {
	const feedUrl = configurationService.getValue<string>('velocity.news.feedUrl')?.trim();
	if (!feedUrl) {
		if (forceShow) {
			notificationService.info(localize('velocityNews.noFeedUrl', "No Velocity news feed URL is configured. Set `velocity.news.feedUrl` in Settings."));
		}
		return;
	}

	let feed: IVelocityNewsFeed | null = null;
	try {
		const context = await requestService.request({ type: 'GET', url: feedUrl, callSite: 'velocityNews' }, token);
		if (context.res.statusCode && (context.res.statusCode < 200 || context.res.statusCode >= 300)) {
			throw new Error(`HTTP ${context.res.statusCode}`);
		}
		feed = await asJson<IVelocityNewsFeed>(context);
	} catch (error) {
		logService.trace('[velocityNews] Failed to fetch news feed:', error);
		if (forceShow) {
			notificationService.warn(localize('velocityNews.fetchFailed', "Could not fetch Velocity news from {0}.", feedUrl));
		}
		return;
	}

	const items = Array.isArray(feed?.items) ? feed.items : [];
	if (items.length === 0) {
		if (forceShow) {
			notificationService.info(localize('velocityNews.empty', "No Velocity news announcements right now."));
		}
		return;
	}

	const seen = loadSeenIds(storageService);
	let shownCount = 0;

	for (const item of items) {
		if (!item?.id || !item?.message) {
			continue;
		}
		if (!forceShow && seen.has(item.id)) {
			continue;
		}

		const fullMessage = item.title ? `${item.title}: ${item.message}` : item.message;
		const actions = item.url ? {
			primary: [{
				id: `velocity.news.open.${item.id}`,
				label: localize('velocityNews.readMore', "Read More"),
				tooltip: item.url,
				class: undefined,
				enabled: true,
				run: () => openerService.open(URI.parse(item.url!))
			}]
		} : undefined;

		notificationService.notify({
			severity: getSeverity(item.severity),
			message: fullMessage,
			actions
		});

		seen.add(item.id);
		shownCount++;
	}

	if (shownCount > 0) {
		saveSeenIds(storageService, seen);
	} else if (forceShow) {
		notificationService.info(localize('velocityNews.upToDate', "You're all caught up on Velocity news."));
	}
}

class VelocityNewsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.velocityNews';

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IRequestService private readonly requestService: IRequestService,
		@IStorageService private readonly storageService: IStorageService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		if (!this.configurationService.getValue<boolean>('velocity.news.enabled')) {
			return;
		}

		const cts = this._register(new CancellationTokenSource());
		void fetchAndShowVelocityNews(
			this.requestService,
			this.configurationService,
			this.storageService,
			this.notificationService,
			this.openerService,
			this.logService,
			cts.token,
			false
		);
	}
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'velocityNews',
	order: 200,
	title: localize('velocityNews.configTitle', "Velocity News"),
	type: 'object',
	properties: {
		'velocity.news.enabled': {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('velocityNews.enabled', "Check the Velocity news feed on startup for new announcements.")
		},
		'velocity.news.feedUrl': {
			type: 'string',
			default: DEFAULT_FEED_URL,
			scope: ConfigurationScope.APPLICATION,
			description: localize('velocityNews.feedUrl', "URL to a JSON news feed (`{ \"items\": [{ \"id\", \"title\", \"message\", \"severity\", \"url\", \"date\" }] }`) used to push announcements to Javenly Velocity.")
		}
	}
});

registerAction2(class CheckVelocityNewsAction extends Action2 {
	constructor() {
		super({
			id: 'velocity.news.check',
			title: localize2('velocityNews.check', "Check for News"),
			category: localize2('velocityNews.category', "Velocity"),
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const requestService = accessor.get(IRequestService);
		const configurationService = accessor.get(IConfigurationService);
		const storageService = accessor.get(IStorageService);
		const notificationService = accessor.get(INotificationService);
		const openerService = accessor.get(IOpenerService);
		const logService = accessor.get(ILogService);
		const cts = new CancellationTokenSource();
		try {
			await fetchAndShowVelocityNews(requestService, configurationService, storageService, notificationService, openerService, logService, cts.token, true);
		} finally {
			cts.dispose();
		}
	}
});

registerWorkbenchContribution2(VelocityNewsContribution.ID, VelocityNewsContribution, WorkbenchPhase.Eventually);
