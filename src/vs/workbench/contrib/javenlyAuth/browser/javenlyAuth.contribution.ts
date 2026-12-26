/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Javenly Innovations / Dylan Sharma. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { streamToBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IRequestService, asJson } from '../../../../platform/request/common/request.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IURLHandler, IURLService } from '../../../../platform/url/common/url.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import {
	AuthenticationSession,
	AuthenticationSessionsChangeEvent,
	IAuthenticationProvider,
	IAuthenticationProviderSessionOptions,
	IAuthenticationService
} from '../../../services/authentication/common/authentication.js';

const PROVIDER_ID = 'javenly';
const PROVIDER_LABEL = 'Javenly Account';
const DEFAULT_SUPABASE_URL = 'https://ezoybnotqpcjztzcmlro.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_ydElQzOVe-CSokC8dIGs6g_vkrsHdtm';
const SECRET_STORAGE_KEY = 'javenly.auth.sessions';
const OAUTH_CALLBACK_AUTHORITY = 'javenly-auth';
const OAUTH_CALLBACK_PATH = '/callback';

interface IStoredJavenlySession {
	readonly id: string;
	readonly accessToken: string;
	readonly refreshToken?: string;
	readonly expiresAt?: number;
	readonly account: {
		readonly id: string;
		readonly label: string;
	};
	readonly scopes: readonly string[];
}

interface ISupabaseTokenResponse {
	readonly access_token?: string;
	readonly refresh_token?: string;
	readonly expires_in?: number;
	readonly user?: {
		readonly id?: string;
		readonly email?: string;
		readonly user_metadata?: {
			readonly user_name?: string;
			readonly full_name?: string;
			readonly name?: string;
		};
	};
	readonly error_description?: string;
	readonly msg?: string;
}

interface ISupabaseUserResponse {
	readonly id?: string;
	readonly email?: string;
	readonly user_metadata?: {
		readonly user_name?: string;
		readonly full_name?: string;
		readonly name?: string;
	};
}

function getAccountLabel(user?: ISupabaseUserResponse): string {
	return user?.email
		|| user?.user_metadata?.user_name
		|| user?.user_metadata?.full_name
		|| user?.user_metadata?.name
		|| 'Javenly User';
}

function toAuthSession(stored: IStoredJavenlySession): AuthenticationSession {
	return {
		id: stored.id,
		accessToken: stored.accessToken,
		account: {
			id: stored.account.id,
			label: stored.account.label
		},
		scopes: [...stored.scopes]
	};
}

class JavenlyAuthProvider extends Disposable implements IAuthenticationProvider, IURLHandler {

	readonly id = PROVIDER_ID;
	readonly label = PROVIDER_LABEL;
	readonly supportsMultipleAccounts = false;

	private readonly _onDidChangeSessions = this._register(new Emitter<AuthenticationSessionsChangeEvent>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	private _sessions: IStoredJavenlySession[] = [];
	private _initialized = false;
	private _pendingOAuthResolve?: (uri: URI) => void;
	private _pendingOAuthReject?: (err: Error) => void;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IRequestService private readonly requestService: IRequestService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IURLService urlService: IURLService,
		@IProductService private readonly productService: IProductService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(urlService.registerHandler(this));
	}

	private getSupabaseConfig(): { url: string; publishableKey: string } | undefined {
		const url = this.configurationService.getValue<string>('javenly.auth.supabaseUrl')?.trim().replace(/\/+$/, '');
		const publishableKey = this.configurationService.getValue<string>('javenly.auth.supabasePublishableKey')?.trim();
		if (!url || !publishableKey) {
			return undefined;
		}
		return { url, publishableKey };
	}

	private async ensureInitialized(): Promise<void> {
		if (this._initialized) {
			return;
		}
		this._initialized = true;
		try {
			const raw = await this.secretStorageService.get(SECRET_STORAGE_KEY);
			if (raw) {
				const parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) {
					this._sessions = parsed;
				}
			}
		} catch (error) {
			this.logService.warn('[javenlyAuth] Failed to read stored sessions:', error);
		}
	}

	private async saveSessions(): Promise<void> {
		if (this._sessions.length === 0) {
			await this.secretStorageService.delete(SECRET_STORAGE_KEY);
		} else {
			await this.secretStorageService.set(SECRET_STORAGE_KEY, JSON.stringify(this._sessions));
		}
	}

	async handleURL(uri: URI): Promise<boolean> {
		if (uri.authority !== OAUTH_CALLBACK_AUTHORITY || uri.path !== OAUTH_CALLBACK_PATH) {
			return false;
		}
		if (this._pendingOAuthResolve) {
			const resolve = this._pendingOAuthResolve;
			this._pendingOAuthResolve = undefined;
			this._pendingOAuthReject = undefined;
			resolve(uri);
		}
		return true;
	}

	async getSessions(_scopes: string[] | undefined, _options: IAuthenticationProviderSessionOptions): Promise<readonly AuthenticationSession[]> {
		await this.ensureInitialized();
		return this._sessions.map(toAuthSession);
	}

	async createSession(scopes: string[], _options: IAuthenticationProviderSessionOptions): Promise<AuthenticationSession> {
		await this.ensureInitialized();

		const config = this.getSupabaseConfig();
		if (!config) {
			const msg = localize('javenlyAuth.notConfigured', "Set `javenly.auth.supabaseUrl` and `javenly.auth.supabasePublishableKey` in Settings to connect your Javenly Account.");
			this.notificationService.warn(msg);
			throw new Error(msg);
		}

		const pick = await this.quickInputService.pick(
			[
				{
					label: localize('javenlyAuth.github', "$(github) Sign in with GitHub"),
					description: localize('javenlyAuth.githubDesc', "Opens your browser via Supabase OAuth"),
					method: 'github' as const
				},
				{
					label: localize('javenlyAuth.email', "$(mail) Sign in with Email & Password"),
					description: localize('javenlyAuth.emailDesc', "Sign in directly with your Javenly email"),
					method: 'email' as const
				}
			],
			{
				title: localize('javenlyAuth.pickTitle', "Connect Javenly Account"),
				placeHolder: localize('javenlyAuth.pickPlaceholder', "Choose how to sign in")
			}
		);

		if (!pick) {
			throw new Error('Cancelled');
		}

		const stored = pick.method === 'github'
			? await this.signInWithGitHub(config, scopes)
			: await this.signInWithEmail(config, scopes);

		const previous = this._sessions;
		this._sessions = [stored];
		await this.saveSessions();

		const session = toAuthSession(stored);
		this._onDidChangeSessions.fire({
			added: [session],
			removed: previous.map(toAuthSession),
			changed: []
		});

		this.notificationService.info(localize('javenlyAuth.signedIn', "Signed in to Javenly Account as {0}.", stored.account.label));
		return session;
	}

	private async signInWithEmail(config: { url: string; publishableKey: string }, scopes: string[]): Promise<IStoredJavenlySession> {
		const email = await this.quickInputService.input({
			title: localize('javenlyAuth.emailTitle', "Javenly Account — Email"),
			placeHolder: 'you@example.com',
			ignoreFocusLost: true
		});
		if (!email) {
			throw new Error('Cancelled');
		}

		const password = await this.quickInputService.input({
			title: localize('javenlyAuth.passwordTitle', "Javenly Account — Password"),
			placeHolder: localize('javenlyAuth.passwordPlaceholder', "Enter your password"),
			password: true,
			ignoreFocusLost: true
		});
		if (!password) {
			throw new Error('Cancelled');
		}

		const cts = new CancellationTokenSource();
		try {
			const res = await this.requestService.request({
				type: 'POST',
				url: `${config.url}/auth/v1/token?grant_type=password`,
				headers: {
					'apikey': config.publishableKey,
					'Content-Type': 'application/json'
				},
				data: JSON.stringify({ email, password }),
				callSite: 'javenlyAuth.email'
			}, cts.token);

			const body = await asJson<ISupabaseTokenResponse>(res);
			if (res.res.statusCode && res.res.statusCode >= 400) {
				throw new Error(body?.error_description || body?.msg || `HTTP ${res.res.statusCode}`);
			}
			if (!body?.access_token) {
				throw new Error(localize('javenlyAuth.noToken', "Supabase did not return an access token."));
			}

			const userId = body.user?.id ?? email;
			const label = getAccountLabel(body.user);
			return {
				id: userId,
				accessToken: body.access_token,
				refreshToken: body.refresh_token,
				expiresAt: body.expires_in ? Date.now() + body.expires_in * 1000 : undefined,
				account: { id: userId, label },
				scopes: scopes.length > 0 ? scopes : ['email']
			};
		} finally {
			cts.dispose();
		}
	}

	private async signInWithGitHub(config: { url: string; publishableKey: string }, scopes: string[]): Promise<IStoredJavenlySession> {
		const redirectTo = `${this.productService.urlProtocol}://${OAUTH_CALLBACK_AUTHORITY}${OAUTH_CALLBACK_PATH}`;
		const authorizeUrl = `${config.url}/auth/v1/authorize?provider=github&redirect_to=${encodeURIComponent(redirectTo)}`;

		const callbackPromise = new Promise<URI>((resolve, reject) => {
			if (this._pendingOAuthReject) {
				this._pendingOAuthReject(new Error('Replaced by a new sign-in attempt'));
			}
			this._pendingOAuthResolve = resolve;
			this._pendingOAuthReject = reject;

			const timer = setTimeout(() => {
				if (this._pendingOAuthReject) {
					this._pendingOAuthResolve = undefined;
					this._pendingOAuthReject = undefined;
					reject(new Error(localize('javenlyAuth.timeout', "GitHub sign-in timed out. Make sure `{0}` is added to your Supabase Redirect URLs.", redirectTo)));
				}
			}, 120_000);

			const originalResolve = this._pendingOAuthResolve;
			this._pendingOAuthResolve = (uri: URI) => {
				clearTimeout(timer);
				originalResolve(uri);
			};
		});

		await this.openerService.open(URI.parse(authorizeUrl), { openExternal: true });
		this.notificationService.info(localize('javenlyAuth.browserOpened', "Finish signing in with GitHub in your browser to connect your Javenly Account."));

		const callbackUri = await callbackPromise;
		const params = new URLSearchParams(callbackUri.fragment || callbackUri.query);
		const errorDescription = params.get('error_description') || params.get('error');
		if (errorDescription) {
			throw new Error(errorDescription);
		}

		const accessToken = params.get('access_token');
		const refreshToken = params.get('refresh_token') ?? undefined;
		const expiresInRaw = params.get('expires_in');
		const expiresIn = expiresInRaw ? parseInt(expiresInRaw, 10) : undefined;

		if (!accessToken) {
			throw new Error(localize('javenlyAuth.missingCallbackToken', "No access token received from Supabase callback."));
		}

		const user = await this.fetchUser(config, accessToken);
		const userId = user?.id ?? 'github-user';
		const label = getAccountLabel(user);

		return {
			id: userId,
			accessToken,
			refreshToken,
			expiresAt: expiresIn && !isNaN(expiresIn) ? Date.now() + expiresIn * 1000 : undefined,
			account: { id: userId, label },
			scopes: scopes.length > 0 ? scopes : ['github']
		};
	}

	private async fetchUser(config: { url: string; publishableKey: string }, accessToken: string): Promise<ISupabaseUserResponse | undefined> {
		const cts = new CancellationTokenSource();
		try {
			const res = await this.requestService.request({
				type: 'GET',
				url: `${config.url}/auth/v1/user`,
				headers: {
					'apikey': config.publishableKey,
					'Authorization': `Bearer ${accessToken}`
				},
				callSite: 'javenlyAuth.user'
			}, cts.token);

			if (res.res.statusCode && res.res.statusCode >= 400) {
				const buf = await streamToBuffer(res.stream);
				this.logService.warn('[javenlyAuth] Failed to fetch user profile:', buf.toString());
				return undefined;
			}
			return await asJson<ISupabaseUserResponse>(res) ?? undefined;
		} catch (error) {
			this.logService.warn('[javenlyAuth] Failed to fetch user profile:', error);
			return undefined;
		} finally {
			cts.dispose();
		}
	}

	async removeSession(sessionId: string): Promise<void> {
		await this.ensureInitialized();
		const index = this._sessions.findIndex(s => s.id === sessionId);
		if (index === -1) {
			return;
		}
		const [removed] = this._sessions.splice(index, 1);
		await this.saveSessions();

		this._onDidChangeSessions.fire({
			added: [],
			removed: [toAuthSession(removed)],
			changed: []
		});
		this.notificationService.info(localize('javenlyAuth.signedOut', "Signed out of Javenly Account."));
	}
}

class JavenlyAuthContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.javenlyAuth';

	constructor(
		@IAuthenticationService authenticationService: IAuthenticationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IRequestService requestService: IRequestService,
		@ISecretStorageService secretStorageService: ISecretStorageService,
		@IQuickInputService quickInputService: IQuickInputService,
		@IOpenerService openerService: IOpenerService,
		@IURLService urlService: IURLService,
		@IProductService productService: IProductService,
		@INotificationService notificationService: INotificationService,
		@ILogService logService: ILogService,
	) {
		super();
		const provider = this._register(new JavenlyAuthProvider(
			configurationService,
			requestService,
			secretStorageService,
			quickInputService,
			openerService,
			urlService,
			productService,
			notificationService,
			logService
		));
		authenticationService.registerAuthenticationProvider(PROVIDER_ID, provider);
		this._register({ dispose: () => authenticationService.unregisterAuthenticationProvider(PROVIDER_ID) });
	}
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'javenlyAuth',
	order: 201,
	title: localize('javenlyAuth.configTitle', "Javenly Account"),
	type: 'object',
	properties: {
		'javenly.auth.supabaseUrl': {
			type: 'string',
			default: DEFAULT_SUPABASE_URL,
			scope: ConfigurationScope.APPLICATION,
			description: localize('javenlyAuth.supabaseUrl', "Your Supabase project URL (for example, `https://xyzcompany.supabase.co`).")
		},
		'javenly.auth.supabasePublishableKey': {
			type: 'string',
			default: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
			scope: ConfigurationScope.APPLICATION,
			description: localize('javenlyAuth.supabasePublishableKey', "Your Supabase publishable key (`sb_publishable_...`) used to connect Javenly accounts.")
		}
	}
});

registerAction2(class SignInJavenlyAction extends Action2 {
	constructor() {
		super({
			id: 'javenly.auth.signIn',
			title: localize2('javenlyAuth.signIn', "Sign In"),
			category: localize2('javenlyAuth.category', "Javenly"),
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const authService = accessor.get(IAuthenticationService);
		await authService.createSession(PROVIDER_ID, ['email']);
	}
});

registerAction2(class SignOutJavenlyAction extends Action2 {
	constructor() {
		super({
			id: 'javenly.auth.signOut',
			title: localize2('javenlyAuth.signOut', "Sign Out"),
			category: localize2('javenlyAuth.category', "Javenly"),
			f1: true
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const authService = accessor.get(IAuthenticationService);
		const sessions = await authService.getSessions(PROVIDER_ID);
		for (const session of sessions) {
			await authService.removeSession(PROVIDER_ID, session.id);
		}
	}
});

registerWorkbenchContribution2(JavenlyAuthContribution.ID, JavenlyAuthContribution, WorkbenchPhase.AfterRestored);
