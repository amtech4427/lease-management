sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/RecordDialog",
	"lease/ui/base/api",
	"lease/ui/model/assign",
	"lease/ui/model/openapi",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/model/Filter",
	"sap/ui/model/json/JSONModel"
], (BaseController, openRecordDialog, api, assign, openapi, MessageBox, MessageToast, Filter, JSONModel) => {
	"use strict";

	const DOCUMENT = "api/v1/openapi.json";

	/** The connection to an ERP: whether there is one, the programs that may sign in, and what they can call. */
	return BaseController.extend("lease.ui.controller.Erp", {
		onInit() {
			const model = new JSONModel({ busy: false, erpEnabled: false, erpFrom: null, saved: null, clients: [], endpoints: [], errors: {} });
			model.setSizeLimit(1000);
			this.setModel(model, "list");
			this.getRouter().getRoute("erp").attachPatternMatched(() => this.show());
		},

		async show() {
			const list = this.getModel("list");
			this.watchChanges(null);
			if (!this.getResource("api-clients")) { this.getRouter().navTo("home", {}, true); return; }
			list.setProperty("/busy", true);
			try {
				const [setting, clients, doc] = await Promise.all([api.get("api/erp"), api.get("api/data/api-clients?top=100"), api.get(DOCUMENT)]);
				this.showSetting(setting);
				assign(list, {
					clients: clients.items, clientsTitle: this.getText("listTitle", [this.getText("erpTokens"), clients.total]), about: doc.info.description, address: new URL("api/v1", document.baseURI).href,
					endpoints: openapi.endpoints(doc, document.baseURI)
				});
				this.watchChanges(() => this.isChanged());
			} catch (error) {
				this.showError(error);
			} finally {
				list.setProperty("/busy", false);
			}
		},

		showSetting(setting) {
			assign(this.getModel("list"), {
				erpEnabled: setting.erpEnabled, erpFrom: setting.erpFrom, saved: setting, isChanged: false, errors: {},
				lostWrite: setting.lostWrite?.length ? this.getText("erpLostWrite", [setting.lostWrite.join(", ")]) : "",
				status: this.getText(setting.erpEnabled ? "erpOnText" : "erpOffText", [setting.open, setting.waiting])
			});
		},

		isChanged() {
			const { erpEnabled, erpFrom, saved } = this.getModel("list").getData();
			return Boolean(saved) && (erpEnabled !== saved.erpEnabled || (erpFrom || null) !== saved.erpFrom);
		},
		onChanged() { assign(this.getModel("list"), { isChanged: this.isChanged(), errors: {} }); },
		onDate(event) {
			this.onChanged();
			if (!event.getParameter("valid")) this.getModel("list").setProperty("/errors/erpFrom", this.getText("badDate"));
		},

		onSave() {
			const { erpEnabled, errors, saved } = this.getModel("list").getData();
			if (errors.erpFrom) { this.byId("erpFrom").focus(); return; }
			if (saved.erpEnabled && !erpEnabled) this.confirm("erpOffConfirm", "switchOff", () => this.save());
			else this.save();
		},
		confirm(text, button, run) {
			const action = this.getText(button);
			MessageBox.confirm(this.getText(text), { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen) => { if (chosen === action) run(); } });
		},

		async save() {
			const list = this.getModel("list");
			const { erpEnabled, erpFrom, saved } = list.getData();
			list.setProperty("/busy", true);
			try {
				const setting = await api.patch("api/erp", { version: saved.version, erpEnabled, erpFrom: erpFrom || null });
				this.showSetting(setting);
				MessageToast.show(this.getText("saved"));
				// Menus, lists and fields differ with and without an ERP.
				if (setting.erpEnabled !== saved.erpEnabled) this.getOwnerComponent().getEventBus().publish("session", "resources");
			} catch (error) {
				if (error.fields?.erpFrom) list.setProperty("/errors", error.fields);
				else this.showError(error);
			} finally {
				list.setProperty("/busy", false);
			}
		},

		// ---- Access tokens ----------------------------------------------------------------

		onAddClient() {
			this.confirmLeave(() => openRecordDialog(this, { name: "api-clients", onSaved: ({ id }) => this.getRouter().navTo("record", { resource: "api-clients", id }) }));
		},
		onOpenClient(event) {
			const { id } = event.getSource().getBindingContext("list").getObject();
			this.confirmLeave(() => this.getRouter().navTo("record", { resource: "api-clients", id }));
		},

		// ---- API library ------------------------------------------------------------------

		onSearch(event) {
			const term = event.getParameter("newValue");
			this.byId("endpoints").getBinding("items").filter(term ? new Filter({ filters: ["path", "summary", "method"].map((path) => new Filter({ path, operator: "Contains", value1: term, caseSensitive: false })), and: false }) : []);
		},
		methodState: (method) => ({ GET: "Information", POST: "Success", PUT: "Warning" })[method] ?? "None",
		requiredText(isRequired) { return isRequired ? this.getText("yes") : ""; },

		async copy(text) {
			try {
				await navigator.clipboard.writeText(text);
				MessageToast.show(this.getText("copied"));
			} catch {
				MessageToast.show(this.getText("copyFailed"));
			}
		},
		onCopyExample(event) { this.copy(event.getSource().getBindingContext("list").getProperty("example")); },
		onCopyAddress() { this.copy(this.getModel("list").getProperty("/address")); },
		async onDownload() {
			try {
				await api.download(DOCUMENT, "lease-management-openapi.json");
			} catch (error) {
				this.showError(error);
			}
		},

		onConfiguration() { this.confirmLeave(() => this.toConfiguration()); }
	});
});
