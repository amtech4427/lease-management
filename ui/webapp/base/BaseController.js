sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/m/MessageBox",
	"sap/ui/core/routing/HashChanger",
	"lease/ui/model/formatter"
], (Controller, MessageBox, HashChanger, formatter) => {
	"use strict";

	/** Kinds of values in the history that are not fields of a record. */
	const LOGGED = { changeKind: "enum", effectiveFrom: "date", erpFrom: "date", signedOn: "date", startDate: "date", endDate: "date" };

	return Controller.extend("lease.ui.base.BaseController", {
		formatter,

		getRouter() { return this.getOwnerComponent().getRouter(); },
		getSession() { return this.getOwnerComponent().getModel("session"); },
		getModel(name) { return this.getView().getModel(name); },
		setModel(model, name) { this.getView().setModel(model, name); },
		/** An interface text. Texts that count something can have a second version ending in `_one`, used when the first number is 1. */
		getText(key, args) {
			const bundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();
			const isOne = args?.find((value) => typeof value === "number") === 1 && bundle.hasText(`${key}_one`);
			return bundle.getText(isOne ? `${key}_one` : key, args);
		},

		/** Description of a record type, or undefined when the user may not open it. */
		getResource(name) {
			const { resources } = this.getOwnerComponent();
			return Object.hasOwn(resources, name) ? resources[name] : undefined;
		},

		/** The route of a record: some lists have a page of their own. */
		placeOf(resource, id) {
			const own = this.getResource(resource)?.ownPage;
			return own ? [own, { id }] : ["record", { resource, id }];
		},
		/** Keeps the page from being used until `work` is done, for questions that come before everything else. */
		async holdPage(work) {
			const view = this.getView();
			view.setBusyIndicatorDelay(0).setBusy(true);
			try { return await work(); } finally { view.setBusy(false); }
		},

		/** Opens a page, also when it is open already: then it starts again. */
		openAgain(route, parameters = {}) {
			const router = this.getRouter();
			const address = router.getURL(route, parameters);
			if (address === HashChanger.getInstance().getHash()) router.parse(address);
			else router.navTo(route, parameters);
		},
		/** Opens a list with everything the user may see, for numbers that count all company codes. Only `filters` narrow it. */
		openAll(resource, filters = {}) {
			const session = this.getSession();
			session.setProperty("/selection", { ...session.getProperty("/selection"), [`list-${resource}`]: "all" });
			this.getOwnerComponent().listStart = { resource, filters };
			this.openAgain("list", { resource });
		},
		/** Opens a record of any list, after asking about unsaved changes. */
		openRecordOf(resource, id) { if (id) this.confirmLeave(() => this.getRouter().navTo(...this.placeOf(resource, id))); },
		/** Opens a document. A change of a contract has its own page; version 1 is the contract itself. */
		openDocument({ resource, recordId, versionNo, changeKind }) {
			if (resource === "contracts" && changeKind && versionNo > 1) this.confirmLeave(() => this.getRouter().navTo("contractChange", { id: recordId, no: versionNo }));
			else this.openRecordOf(resource, recordId);
		},

		/** Setup pages this user may open. */
		getConfiguration() { return Object.entries(this.getOwnerComponent().resources).filter(([, r]) => r.page && r.group === "configuration"); },
		canBuildReports() { return Boolean(this.getResource("reports")?.canCreate); },
		canConfigure() { return this.getConfiguration().length > 0; },
		toConfiguration() { this.getRouter().navTo("configuration"); },

		/** A field of a record as text. References show the text the server sent with them. */
		display(resource, name, record) {
			const field = resource.fields[name];
			// An empty amount would look like nothing was entered.
			if (field?.amount && record.hidden?.includes(field.amount)) return this.getText("notInRole");
			const value = formatter.value((key) => this.getText(key), name, field, record[field?.type === "ref" ? `${name}Text` : name]);
			const unit = this.getSession().getProperty("/areaUnit");
			return field?.type === "area" && unit && value !== "–" ? `${value} ${unit}` : value;
		},

		askingRentText(amount, decimals, currency, hidden) { return hidden?.includes("rate") ? this.getText("notInRole") : formatter.money(amount, decimals, currency); },

		/**
		 * Runs `leave` at once, or after the user agrees to discard unsaved changes.
		 * A page with a form registers a check with `watchChanges`.
		 */
		confirmLeave(leave, stay = () => {}) {
			const component = this.getOwnerComponent();
			if (!component.hasUnsavedChanges?.()) { leave(); return; }
			this.confirmDiscard(() => {
				component.hasUnsavedChanges = null;
				leave();
			}, stay);
		},

		confirmDiscard(leave, stay = () => {}) {
			const discard = this.getText("discard");
			MessageBox.confirm(this.getText("discardText"), {
				actions: [discard, this.getText("keepEditing")],
				emphasizedAction: discard,
				onClose: (action) => (action === discard ? leave() : stay())
			});
		},

		/** One entry of the change history in words. `main` describes the record the page shows. */
		describeChange(main, { entityType, action, changes, ...rest }) {
			const own = entityType === main.entity;
			const resource = own ? main : Object.values(this.getOwnerComponent().resources).find((r) => r.entity === entityType);
			const getText = (key) => this.getText(key);
			// References were recorded as the text people saw at the time.
			const show = (field, value) => formatter.value(getText, field, resource?.fields[field] ?? { type: LOGGED[field] }, value);
			const lines = Object.entries(changes)
				.filter(([, { from, to }]) => !(from === null && to === false))
				.map(([field, { from, to }]) => `${getText(`field_${field}`)}: ${action === "created" ? show(field, to) : action === "deleted" ? show(field, from) : `${show(field, from)} → ${show(field, to)}`}`);
			const text = getText(`action_${action}`);
			return { ...rest, changedBy: rest.changedBy ?? getText("system"), actionText: own ? text : `${getText(`entity_${entityType}`)}: ${text.toLowerCase()}`, changesText: lines.join("\n") };
		},

		/** Asks before something that is hard to undo. */
		confirm(text, action, run) {
			MessageBox.confirm(text, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen) => { if (chosen === action) run(); } });
		},

		watchChanges(check) { this.getOwnerComponent().hasUnsavedChanges = check; },

		/** Shows a failure. Being signed out is handled once, by the shell. */
		showError(error) {
			// The application itself asks about these.
			if (error.status === 401 || error.code === "client_changed") return;
			// Messages of fields that are not on the screen would otherwise be lost.
			const details = Object.entries(error.fields || {}).map(([name, message]) => `${this.getText(`field_${name}`)}: ${message}`);
			// Pages that cannot open go back to their list, which would close the message before anyone reads it.
			MessageBox.error([error.message, ...details].join("\n"), { closeOnNavigation: false });
		}
	});
});
