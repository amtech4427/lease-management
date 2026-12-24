sap.ui.define([
	"lease/ui/base/LiveController",
	"lease/ui/base/StepDialog",
	"lease/ui/base/api",
	"lease/ui/base/companyChoice",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/core/format/DateFormat"
], (LiveController, openStepDialog, api, companyChoice, assign, formatter, MessageBox, MessageToast, DateFormat) => {
	"use strict";

	const isoDate = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
	const MOST_PROBLEMS = 10;

	/** What the pages of posting runs, journals and exports share. "new" in the address opens the page to make one, for the company code that is there too. */
	return LiveController.extend("lease.ui.base.FinancePage", {
		/** @param {string} route name of the route @param {string} resource the records it shows, also the name of their address */
		startFinancePage(route, resource) {
			this._route = route;
			this._name = resource;
			this.startPage(route, this.empty());
		},

		empty: () => ({ isNew: false, code: "", entries: [], accounts: [], lines: [], problems: [], changes: [] }),

		show({ id, "?query": query }) {
			this._id = id;
			this._query = query;
			this.getModel("list").setData({ busy: false, onState: "None", ...this.empty(), isNew: id === "new" });
			this.load();
		},

		async load() {
			const resource = this.getResource(this._name);
			const isNew = this._id === "new";
			if (!resource || (isNew && !resource.canCreate)) { this.getRouter().navTo("home", {}, true); return; }
			if (isNew) { this.chooseCompany(); return; }
			const id = this._id;
			const list = this.getModel("list");
			list.setProperty("/busy", true);
			try {
				const [record, changes] = await Promise.all([api.get(`api/${this._name}/${encodeURIComponent(id)}`), api.get(`api/data/${this._name}/${encodeURIComponent(id)}/changes`)]);
				if (id !== this._id) return;
				assign(list, { ...record, changes: changes.items.map((change) => this.describeChange(resource, change)) });
			} catch (error) {
				if (id !== this._id) return;
				this.showError(error);
				if (error.status === 404 || error.status === 400) this.toList();
			} finally {
				if (id === this._id) list.setProperty("/busy", false);
			}
		},

		/** The company code comes before everything else and cannot change afterwards. */
		async chooseCompany() {
			const company = await companyChoice.companyOfNew(this, { resource: this._name, route: this._route, query: this._query });
			if (!company) return;
			assign(this.getModel("list"), { companyCodeId: company.key, companyCodeIdText: company.text });
			this.startNew();
		},

		/** The first or last day of a month, counted from this one. */
		monthStart(shift = 0) { const now = new Date(); return isoDate.format(new Date(now.getFullYear(), now.getMonth() + shift, 1)); },
		monthEnd() { const now = new Date(); return isoDate.format(new Date(now.getFullYear(), now.getMonth() + 1, 0)); },
		today: () => isoDate.format(new Date()),

		/** Runs a step that changes something, and shows a failure. */
		async run(work) {
			const list = this.getModel("list");
			list.setProperty("/busy", true);
			try {
				return await work();
			} catch (error) {
				this.showError(error);
				return undefined;
			} finally {
				list.setProperty("/busy", false);
			}
		},

		confirm(text, action, work) {
			MessageBox.confirm(text, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen) => { if (chosen === action) work(); } });
		},

		openReverse(title, text, latest, onDone) {
			const today = this.today();
			openStepDialog(this, {
				title: `${title}: ${this.getModel("list").getProperty("/code")}`, text, action: this.getText("reverse"), label: this.getText("field_postingDate"), field: "postingDate",
				value: latest > today ? latest : today, isDate: true, required: true, withReason: true,
				send: async (postingDate, reason) => { this._reversal = await api.post(`api/${this._name}/${this._id}/reverse`, { postingDate, reason }); },
				onDone: () => { MessageToast.show(this.getText("reversed")); onDone(this._reversal); }
			});
		},

		// ---- What is missing --------------------------------------------------------------

		showProblems(problems) {
			const shown = problems.slice(0, MOST_PROBLEMS).map((p) => ({ ...p, text: this.getText(`problem_${p.kind}`, [p.names.join(", ")]), canOpen: Boolean(p.kind === "not_extended" ? this.getResource(p.resource)?.canExtend : this.getResource(p.resource)) }));
			if (problems.length > MOST_PROBLEMS) shown.push({ text: this.getText("moreProblems", [problems.length - MOST_PROBLEMS]), canOpen: false });
			return shown;
		},
		onProblem(event) {
			const { resource, id } = event.getSource().getBindingContext("list").getObject();
			if (id) this.openRecord(resource, id);
			else this.getRouter().navTo("list", { resource });
		},

		// ---- Texts and links --------------------------------------------------------------

		journalKindText(kind) { return kind ? this.getText(`enum_journalKind_${kind}`) : ""; },
		erpStatusText(status, isElsewhere) { return isElsewhere ? this.getText("sentElsewhere") : status ? this.getText(`enum_erpStatus_${status}`) : ""; },
		answerText(documentNo, message) { return [documentNo, message].filter(Boolean).join(" · "); },
		/** One side of a journal line. The empty side stays empty, so the eye finds the other. */
		sideText: (value, decimals) => (Number(value) ? formatter.money(value, decimals) : ""),
		periodText(from, to) { return from ? `${formatter.date(from)} – ${formatter.date(to)}` : ""; },
		count(key, rows) { return this.getText("listTitle", [this.getText(key), rows?.length ?? 0]); },

		onOpenEntry(event) {
			const { id, contractId } = event.getSource().getBindingContext("list").getObject();
			// Before posting there is no journal yet, but the contract explains the amount.
			if (id) this.openJournal(id);
			else if (this.getResource("contracts")) this.getRouter().navTo("contract", { id: contractId });
		},
		openJournal(id) { this.getRouter().navTo("journal", { id }); },
		toList() { this.getRouter().navTo("list", { resource: this._name }); }
	});
});
