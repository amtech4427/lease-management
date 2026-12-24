sap.ui.define([
	"lease/ui/base/BaseController", "lease/ui/base/api", "lease/ui/base/PasswordDialog", "lease/ui/base/SystemDialog", "lease/ui/model/formatter", "lease/ui/model/assign",
	"sap/m/ActionSheet", "sap/m/Button", "sap/m/MessageBox", "sap/m/MessageToast", "sap/ui/model/Filter", "sap/ui/model/json/JSONModel"
], (BaseController, api, openPasswordDialog, openForm, formatter, assign, ActionSheet, Button, MessageBox, MessageToast, Filter, JSONModel) => {
	"use strict";

	const LOOK_EVERY = 5000;
	const zones = () => (Intl.supportedValuesOf?.("timeZone") ?? ["UTC"]).map((zone) => ({ key: zone, text: zone }));

	/** The system level of a shared installation: clients, and the people of Product Development and Product Support. It works without a client. */
	return BaseController.extend("lease.ui.controller.System", {
		formatter,

		onInit() {
			const model = new JSONModel({ clients: [], requests: [], people: [], history: [], isDeveloper: false, busy: false });
			model.setSizeLimit(5000);
			this.setModel(model, "system");
		},

		/** @param {object} platform what api/platform/clients answered */
		show(platform) {
			this._csrfToken = platform.csrfToken;
			assign(this.getModel("system"), { displayName: platform.displayName, isDeveloper: platform.team === "development", team: this.getText(`team_${platform.team}`) });
			if (platform.mustChangePassword) { this.changePassword(true); return undefined; }
			return this.load();
		},

		send(method, path, body) { return api[method](`api/platform/${path}`, body, { csrfToken: this._csrfToken }); },

		async load() {
			const model = this.getModel("system");
			clearTimeout(this._look);
			model.setProperty("/busy", true);
			try {
				const isDeveloper = model.getProperty("/isDeveloper");
				const [system, people, history] = await Promise.all([api.get("api/platform/system"), isDeveloper ? api.get("api/platform/people") : null, isDeveloper ? api.get("api/platform/history") : null]);
				const names = new Map(system.clients.map((c) => [c.id, c.name]));
				const requests = system.requests ?? [];
				assign(model, {
					clients: system.clients, logos: system.logos ?? [], history: history?.items ?? [],
					// A failed request stays in sight until a later one for the same client.
					requests: requests.filter((r, i) => r.state !== "done" && requests.findIndex((other) => other.code === r.code) === i),
					people: (people?.items ?? []).map((p) => ({ ...p, clientNames: p.team === "development" ? this.getText("allClients") : p.clientIds.map((id) => names.get(id)).filter(Boolean).join(", ") || this.getText("noClientsShort") }))
				});
				if (requests.some((r) => ["waiting", "working"].includes(r.state))) this._look = setTimeout(() => this.load(), LOOK_EVERY);
			} catch (error) {
				this.showError(error);
			} finally {
				model.setProperty("/busy", false);
			}
		},

		// ---- Texts ------------------------------------------------------------------------------

		requestText(kind, state, code, name, message) {
			return state ? this.getText(`request_${kind}_${state}`, [name || code, message ?? ""]) : "";
		},
		aboutText: (client, person) => [client, person].filter(Boolean).join(", "),
		requestType: (state) => (state === "failed" ? "Error" : "Information"),
		actionText(action, details) {
			if (!action) return "";
			const { reason, clients, team } = details ?? {};
			return [this.getText(`systemAction_${action}`), team && this.getText(`team_${team}`), clients?.length && clients.join(", "), reason].filter(Boolean).join(" · ");
		},

		// ---- Clients ----------------------------------------------------------------------------

		clientOf: (event) => event.getSource().getBindingContext("system").getObject(),

		onSearch(event) {
			const text = event.getParameter("newValue").trim();
			this.byId("clients").getBinding("items").filter(text ? new Filter({ filters: ["name", "code"].map((field) => new Filter(field, "Contains", text)), and: false }) : []);
		},

		async onOpen(event) {
			const { code } = this.clientOf(event);
			this.getModel("system").setProperty("/busy", true);
			try {
				await this.send("post", "open", { code });
				this.restart();
			} catch (error) {
				this.getModel("system").setProperty("/busy", false);
				this.showError(error);
			}
		},

		/** The name and colors of the client come with the page, so it is loaded again. */
		restart() {
			window.history.replaceState(null, "", window.location.pathname);
			window.location.reload();
		},

		lookFields(c = {}) {
			return [
				{ name: "timeZone", kind: "search", label: this.getText("field_timeZone"), value: c.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, items: zones(), required: true },
				{ name: "brandColor", label: this.getText("field_brandColor"), value: c.brandColor, placeholder: "#333a42", hint: this.getText("brandColorHint") },
				{ name: "logoFile", kind: "choice", label: this.getText("field_logoFile"), value: c.logoFile ?? "", items: [{ key: "", text: this.getText("standardLogo") }, ...this.getModel("system").getProperty("/logos").map((name) => ({ key: name, text: name }))] }
			];
		},
		look: ({ brandColor, logoFile, ...values }) => ({ ...values, brandColor: brandColor || null, logoFile: logoFile || null }),

		onAddClient() {
			openForm(this, {
				title: this.getText("addClient"), intro: this.getText("addClientText"), saveText: this.getText("addClient"),
				fields: [
					{ name: "name", label: this.getText("field_name"), required: true }, { name: "code", label: this.getText("clientCode"), required: true, hint: this.getText("clientCodeHint") }, ...this.lookFields(),
					{ name: "displayName", label: this.getText("firstAdministrator"), required: true }, { name: "email", label: this.getText("field_email"), required: true },
					{ name: "password", kind: "password", label: this.getText("startingPassword"), required: true, hint: this.getText("startingPasswordHint") }
				],
				send: (values) => this.send("post", "requests", this.look(values)), onDone: () => this.load()
			});
		},

		onEditClient(event) {
			const c = this.clientOf(event);
			openForm(this, {
				title: this.getText("editClient", [c.name]), fields: [{ name: "name", label: this.getText("field_name"), value: c.name, required: true }, ...this.lookFields(c)],
				send: (values) => this.send("patch", `clients/${c.id}`, this.look(values)), onDone: () => this.load()
			});
		},

		onAccess(event) {
			const isOn = event.getParameter("state");
			const c = this.clientOf(event);
			// The switch shows what is saved, not what was pressed.
			event.getSource().setState(c.supportAccess);
			openForm(this, {
				title: this.getText(isOn ? "accessOnTitle" : "accessOffTitle", [c.name]), intro: this.getText(isOn ? "accessOnText" : "accessOffText"), saveText: this.getText(isOn ? "turnOn" : "turnOff"),
				fields: [{ name: "reason", kind: "long", label: this.getText("field_reason"), required: isOn }],
				send: ({ reason }) => this.send("post", `clients/${c.id}/access`, { isOn, ...(reason ? { reason } : {}) }), onDone: () => this.load()
			});
		},

		onBlock(event) {
			const c = this.clientOf(event);
			const text = this.getText(c.isActive ? "blockClient" : "reopenClient");
			MessageBox.confirm(this.getText(c.isActive ? "blockClientText" : "reopenClientText", [c.name]), {
				title: text, actions: [text, MessageBox.Action.CANCEL], emphasizedAction: text,
				onClose: async (action) => {
					if (action !== text) return;
					try {
						await this.send("post", `clients/${c.id}/${c.isActive ? "block" : "reopen"}`, {});
						await this.load();
					} catch (error) {
						this.showError(error);
					}
				}
			});
		},

		// ---- People -----------------------------------------------------------------------------

		personFields(p = {}) {
			return [
				{ name: "displayName", label: this.getText("field_name"), value: p.displayName, required: true },
				{ name: "team", kind: "choice", label: this.getText("field_team"), value: p.team ?? "support", items: ["support", "development"].map((key) => ({ key, text: this.getText(`team_${key}`) })), hint: this.getText("teamHint") },
				{ name: "clientIds", kind: "several", label: this.getText("assignedClients"), value: p.clientIds, items: this.getModel("system").getProperty("/clients").map(({ id, name }) => ({ key: id, text: name })), hint: this.getText("assignedClientsHint") }
			];
		},

		onAddPerson() {
			openForm(this, {
				title: this.getText("addPerson"), saveText: this.getText("add"),
				fields: [...this.personFields(), { name: "email", label: this.getText("field_email"), required: true }, { name: "password", kind: "password", label: this.getText("startingPassword"), required: true, hint: this.getText("startingPasswordHint") }],
				send: (values) => this.send("post", "people", values), onDone: () => this.load()
			});
		},

		onEditPerson(event) {
			const p = this.clientOf(event);
			openForm(this, {
				title: p.displayName, fields: [...this.personFields(p), { name: "isActive", kind: "yesNo", label: this.getText("maySignIn"), value: p.isActive }],
				send: (values) => this.send("patch", `people/${p.id}`, values), onDone: () => this.load()
			});
		},

		onGivePassword(event) {
			const p = this.clientOf(event);
			openForm(this, {
				title: this.getText("newPasswordFor", [p.displayName]), fields: [{ name: "password", kind: "password", label: this.getText("startingPassword"), required: true, hint: this.getText("startingPasswordHint") }],
				send: (values) => this.send("post", `people/${p.id}/password`, values), onDone: () => { MessageToast.show(this.getText("passwordChanged")); this.load(); }
			});
		},

		// ---- Own account ------------------------------------------------------------------------

		onAvatar(event) {
			if (!this._menu) {
				this._menu = new ActionSheet({
					showCancelButton: false,
					buttons: [
						new Button({ text: this.getText("changePassword"), icon: "sap-icon://key", press: () => this.changePassword() }),
						new Button({ text: this.getText("signOut"), icon: "sap-icon://log", press: () => this.signOut() })
					]
				});
				this.getView().addDependent(this._menu);
			}
			this._menu.openBy(event.getSource());
		},

		changePassword(required = false) {
			openPasswordDialog(this, {
				own: true, title: this.getText("changePassword"), intro: this.getText(required ? "mustChangeSystemText" : "changePasswordText"),
				send: (values) => this.send("post", "password", values),
				onDone: () => { MessageToast.show(this.getText("passwordChanged")); if (required) this.load(); },
				...(required ? { onCancel: () => this.signOut(), cancelText: this.getText("signOut") } : {})
			});
		},

		async signOut() {
			try {
				await this.send("post", "logout", {});
				this.restart();
			} catch (error) {
				this.showError(error);
			}
		}
	});
});
