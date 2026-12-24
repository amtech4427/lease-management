sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/base/ClientDialog",
	"lease/ui/base/PasswordDialog",
	"lease/ui/base/workItems",
	"lease/ui/model/assign",
	"sap/m/ActionSheet",
	"sap/m/Button",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/tnt/NavigationListGroup",
	"sap/tnt/NavigationListItem",
	"sap/ui/Device",
	"sap/ui/model/json/JSONModel"
], (
	BaseController, api, openClients, openPasswordDialog, workItems, assign, ActionSheet, Button, MessageBox, MessageToast, NavigationListGroup, NavigationListItem, Device, JSONModel
) => {
	"use strict";

	/** The menu entry that belongs to a route, where the address does not say it. */
	const PLACES = {
		home: "home", offer: "offers", contract: "contracts", contractChange: "contracts", approvals: "approvals", occupancy: "occupancy", buildingOccupancy: "occupancy", vacancy: "vacancy",
		postingRun: "posting-runs", journal: "journals", export: "exports",
		configuration: "configuration", report: "reports", reportBuilder: "reportBuilder", role: "configuration", workflow: "configuration", template: "configuration", erp: "configuration"
	};
	/** Pages that are not lists of records. */
	const OWN_PAGES = { home: "home", approvals: "approvals", occupancy: "pie-chart", vacancy: "key", reportBuilder: "create-form" };
	/** The sections of the menu, each in the order of the work. Setup is not here: it is behind the gear. */
	const MENU = {
		master: ["buildings", "spaces", "partners", "charts-of-accounts", "gl-accounts", "profit-centers", "cost-centers", "payment-terms", "tax-codes"],
		transactions: ["approvals", "vacancy", "offers", "contracts", "occupancy", "permits", "posting-runs", "exports"],
		reporting: ["reports", "reportBuilder", "journals"]
	};

	/** How often the bell looks for news while the page is visible. */
	const LOOK_EVERY = 2 * 60_000;

	return BaseController.extend("lease.ui.controller.App", {
		...workItems,

		onInit() {
			this.getView().addStyleClass(this.getOwnerComponent().getContentDensityClass());
			this.byId("shell").setSideExpanded(Device.system.desktop);
			this.setModel(new JSONModel({ kinds: [], total: 0, news: [], unread: 0, tab: "work", isLoaded: false }), "work");
			api.onSignedOut(() => this.onSignedOut());
			api.onClientChanged(() => this.askReload("clientChangedText", "clientChangedTitle", "reload"));
			this.getOwnerComponent().getEventBus().subscribe("session", "signedIn", () => this.start());
			this.getOwnerComponent().getEventBus().subscribe("reminders", "changed", () => this.showReminders());
			this.getOwnerComponent().getEventBus().subscribe("session", "resources", () => this.refreshResources());
			this.start();
		},

		/** After a setting changed what the pages and the menu show. */
		async refreshResources() {
			const component = this.getOwnerComponent();
			try {
				const { hasErp, companyCodes } = await api.get("api/me");
				assign(this.getSession(), { hasErp, companyCodes });
				await component.loadResources();
				this.buildNavigation();
				this.markPlace();
				this.showReminders();
			} catch (error) {
				this.showError(error);
			}
		},

		/** Shows the application to a signed-in user, or the sign-in page. */
		async start() {
			const component = this.getOwnerComponent();
			const root = this.byId("root");
			try {
				const session = this.getSession();
				if (!session.getProperty("/brand/name")) {
					const brand = await api.get("branding/brand.json");
					session.setProperty("/brand", brand);
					document.title = brand.name;
				}
				const asksClient = session.getProperty("/brand/asksClient");
				const isSignedIn = await component.loadSession().catch((error) => {
					// A client that cannot be opened now must not keep anyone from another one.
					if (!asksClient || error.status !== 503) throw error;
					this.byId("login").getController().showMessage(error.message);
					return false;
				});
				if (!isSignedIn) {
					root.to(this.byId("login"), "show");
					// Someone of the system has signed in: the system page, where they open a client.
					const platform = asksClient ? await api.get("api/platform/clients", { allowSignedOut: true }) : null;
					if (platform) this.showSystem(platform);
					return;
				}
				if (session.getProperty("/user/mustChangePassword")) {
					this.changePassword(true);
					return;
				}
				await component.loadResources();
				this.buildNavigation();
				this.byId("configurationButton").setVisible(this.canConfigure());
				root.to(this.byId("shell"), "show");
				component.getRouter().attachRouteMatched((event) => {
					this._route = event.getParameter("name");
					this._place = { resource: PLACES[event.getParameter("name")] ?? "home", ...event.getParameter("arguments") };
					this.markPlace();
					this.showReminders();
				}).initialize();
				this._looks ??= setInterval(() => { if (!document.hidden && !this._asksReload) this.showReminders(); }, LOOK_EVERY);
			} catch (error) {
				this.showError(error);
			}
		},

		/** Menu groups in a fixed order, with the pages this user may open. */
		buildNavigation() {
			const { resources } = this.getOwnerComponent();
			// Which lists the user may open. Texts are links only then.
			this.getSession().setProperty("/pages", Object.fromEntries(Object.entries(resources).filter(([, r]) => r.page).map(([name]) => [name, true])));
			const list = this.byId("navigationList");
			list.destroyItems();
			list.addItem(new NavigationListItem({ key: "home", text: this.getText("home"), icon: "sap-icon://home" }));
			for (const [group, keys] of Object.entries(MENU)) {
				// Approvals join later, for approvers only.
				const isOpen = { approvals: false, reportBuilder: Boolean(resources.reports?.canCreate) };
				const items = keys.filter((key) => (OWN_PAGES[key] ? isOpen[key] ?? resources.buildings : resources[key]?.page))
					.map((key) => new NavigationListItem({ key, text: this.getText(OWN_PAGES[key] ? key : `res_${key}`), icon: `sap-icon://${OWN_PAGES[key] ?? resources[key].icon}` }));
				if (items.length) list.addItem(new NavigationListGroup({ text: this.getText(`navGroup_${group}`), items }));
			}
		},

		/** Says in the menu how much waits in all company codes: approvals, and permits that run out. Only approvers have the entry for approvals. */
		async showReminders() {
			let result;
			try {
				result = await api.get("api/reminders");
			} catch {
				// The numbers are a convenience; the pages themselves report problems.
				return;
			}
			this.getModel("work").setProperty("/unread", result.unread);
			const groups = this.byId("navigationList").getItems();
			const find = (key) => groups.flatMap((group) => group.getItems()).find((item) => item.getKey() === key);
			if (!find("approvals") && result.isApprover) {
				(find("offers") ?? find("contracts")).getParent().insertItem(new NavigationListItem({ key: "approvals", icon: "sap-icon://approvals" }), 0);
				this.markPlace();
			}
			for (const [key, name, count] of [["approvals", "approvals", result.approvals], ["permits", "res_permits", result.permits]])
				find(key)?.setText(count ? this.getText("listTitle", [this.getText(name), count]) : this.getText(name));
		},

		// ---- Bell -------------------------------------------------------------------------

		countedText(key, count) { return count ? this.getText("listTitle", [this.getText(key), count]) : this.getText(key); },
		newsTitle(kind, actor) { return kind ? this.getText(`news_${kind}`, [actor ?? this.getText("someone")]) : ""; },
		newsText(name, resource, code, versionNo, changeKind, comment, createdAt) {
			return name ? [name, this.workDocument(resource, code, versionNo, changeKind), comment && `“${comment}”`, this.formatter.dateTime(createdAt)].filter(Boolean).join("\n") : "";
		},

		async onBell(event) {
			const button = event.getSource();
			this._bell ??= this.loadFragment({ name: "lease.ui.view.Bell" });
			const popover = await this._bell;
			popover.setBusy(true).openBy(button);
			try {
				const [{ items: kinds, total }, { items: news, unread }] = await Promise.all([api.get("api/action-items"), api.get("api/notifications")]);
				// Someone who has nothing to do sees the news first.
				assign(this.getModel("work"), { kinds: this.withKind(kinds), total, news, unread, isLoaded: true, tab: !total && unread ? "news" : "work" });
			} catch (error) {
				popover.close();
				this.showError(error);
			} finally {
				popover.setBusy(false);
			}
		},
		async onCloseBell() { (await this._bell).close(); },
		onBellClosed() { this.byId("bellButton").focus(); },
		beforeLeave() { this.onCloseBell(); },

		async readNews(which) {
			try {
				const { unread } = await api.post("api/notifications/read", which);
				const work = this.getModel("work");
				assign(work, { unread, news: work.getProperty("/news").map((n) => (which.all || which.ids.includes(n.id) ? { ...n, isRead: true } : n)) });
			} catch (error) {
				this.showError(error);
			}
		},
		onReadAll() { this.readNews({ all: true }); },
		onNews(event) {
			const item = event.getSource().getBindingContext("work").getObject();
			if (!item.isRead) this.readNews({ ids: [item.id] });
			this.beforeLeave();
			this.openDocument(item);
		},

		/** Marks the menu entry of the open page. Setup pages have none, so then nothing is marked. */
		markPlace() {
			const navigation = this.byId("navigation");
			const key = this._place?.resource;
			const items = this.byId("navigationList").getItems().flatMap((item) => [item, ...item.getItems()]);
			if (items.some((item) => item.getKey?.() === key)) navigation.setSelectedKey(key);
			else navigation.setSelectedItem(null);
		},

		onToggleMenu() {
			const shell = this.byId("shell");
			shell.setSideExpanded(!shell.getSideExpanded());
		},

		/** The system level: clients, and the people who look after them. */
		showSystem(platform) {
			this.byId("root").to(this.byId("system"), "show");
			return this.byId("system").getController().show(platform);
		},

		/** Another client, for system people. */
		async onClient() {
			try {
				const platform = await api.get("api/platform/clients");
				openClients(this, { platform, current: this.getSession().getProperty("/client/code"), toSystem: () => this.confirmLeave(() => this.showSystem(platform)) });
			} catch (error) {
				this.showError(error);
			}
		},

		onConfiguration() { this.confirmLeave(() => this.getRouter().navTo("configuration")); },

		onHome() { this.confirmLeave(() => this.getRouter().navTo("home")); },

		onNavigate(event) {
			const key = event.getParameter("item").getKey();
			if (!key) return;
			this.confirmLeave(
				() => {
					if (key === "reportBuilder") { this.getRouter().navTo(key, { id: "new" }); return; }
					// Choosing an entry of the menu asks for the company codes, also on the page that is open.
					this.getOwnerComponent().menuPage = OWN_PAGES[key] ? key : `list-${key}`;
					this.openAgain(...(OWN_PAGES[key] ? [key] : ["list", { resource: key }]));
				},
				() => this.markPlace()
			);
			if (Device.system.phone) this.byId("shell").setSideExpanded(false);
		},

		onAvatar(event) {
			if (!this._userMenu) {
				this._userMenu = new ActionSheet({
					title: this.getText("signedInAs", [this.getSession().getProperty("/user/displayName")]),
					showCancelButton: false,
					buttons: [
						// Someone of the platform has no password here.
						new Button({ text: this.getText("changePassword"), icon: "sap-icon://key", visible: !this.getSession().getProperty("/user/isPlatform"), press: () => this.changePassword() }),
						new Button({ text: this.getText("signOut"), icon: "sap-icon://log", press: () => this.confirmLeave(() => this.signOut()) })
					]
				});
				this.getView().addDependent(this._userMenu);
			}
			this._userMenu.openBy(event.getSource());
		},

		/** @param {boolean} [required] after an administrator set the password; the only other choice is signing out */
		changePassword(required = false) {
			openPasswordDialog(this, {
				own: true,
				title: this.getText("changePassword"),
				intro: this.getText(required ? "mustChangeText" : "changePasswordText"),
				send: (values) => api.post("api/me/password", values),
				onDone: () => {
					MessageToast.show(this.getText("passwordChanged"));
					if (required) this.start();
				},
				...(required ? { onCancel: () => this.signOut(), cancelText: this.getText("signOut") } : {})
			});
		},

		async signOut() {
			try {
				await api.post("api/logout");
				this.watchChanges(null);
				window.location.reload();
			} catch (error) {
				this.showError(error);
			}
		},

		onSignedOut() { this.askReload("signedOutText", "signedOutTitle", "signIn"); },

		/** Nothing works on this page any more, so the only choice is loading it again. */
		askReload(text, title, action) {
			if (this._asksReload) return;
			this._asksReload = true;
			MessageBox.warning(this.getText(text), {
				title: this.getText(title), closeOnNavigation: false,
				actions: [this.getText(action)],
				onClose: () => {
					this.watchChanges(null);
					window.location.reload();
				}
			});
		}
	});
});
