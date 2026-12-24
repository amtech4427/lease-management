sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/base/chooseDialog",
	"lease/ui/base/workflowEditor",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/model/json/JSONModel"
], (BaseController, api, openChoice, workflowEditor, assign, formatter, MessageBox, MessageToast, JSONModel) => {
	"use strict";

	const asKey = (value) => (value ? String(value) : "");

	/** Designing one approval workflow. Only drafts can be edited; the active one goes on until a draft takes its place. */
	return BaseController.extend("lease.ui.controller.Workflow", {
		onInit() {
			const model = new JSONModel(this.empty());
			model.setSizeLimit(2000);
			this.setModel(model, "list");
			this.getRouter().getRoute("workflow").attachPatternMatched((event) => this.show(event.getParameter("arguments").id));
		},

		empty: () => ({
			id: null, isNew: false, status: "", name: "", companyKey: "", kindKey: "all", contractTypeKey: "", replacesId: null, version: null, draftId: null, title: "", busy: false,
			canEdit: false, canChange: false, canRetire: false, canDelete: false, companies: [], contractTypes: [], changes: [], versionRows: [], findings: [], isChecked: false, errors: {},
			currencyCode: "", tryKind: "offer", tryAmount: "", tried: null
		}),

		async show(id) {
			this._id = id;
			this.watchChanges(null);
			if (!this.getResource("workflows")) { this.getRouter().navTo("home", {}, true); return; }
			const list = this.getModel("list");
			assign(list, { ...this.empty(), busy: true, title: this.getText("newWorkflow") });
			try {
				if (id === "new") {
					const { items } = await api.get("api/options/workflows/companyCodeId");
					if (id !== this._id) return;
					const companies = items.map(({ key, text }) => ({ key: String(key), text }));
					assign(list, { isNew: true, canEdit: true, companies, companyKey: companies.length === 1 ? companies[0].key : "" });
					await this.loadContractTypes();
					this.watch();
					return;
				}
				const record = await api.get(`api/workflows/${encodeURIComponent(id)}`);
				this._editor ??= workflowEditor.create(this, { own: "key", onChange: () => this.onChanged() }).then((editor) => { this.byId("editor").addItem(editor.control); return editor; });
				const editor = await this._editor;
				if (id !== this._id) return;
				await this.open(record, editor);
				await this.loadChanges(id);
				if (id !== this._id) return;
				this.watch();
			} catch (error) {
				if (id !== this._id) return;
				this.showError(error);
				this.toList();
			} finally {
				if (id === this._id) list.setProperty("/busy", false);
			}
		},

		async open(record, editor) {
			assign(this.getModel("list"), {
				...this.empty(), ...record, busy: true, companyKey: asKey(record.companyCodeId), kindKey: record.subjectKind ?? "all", contractTypeKey: asKey(record.contractTypeId), title: record.name,
				companies: [{ key: asKey(record.companyCodeId), text: record.companyCodeIdText }], contractTypes: this.typeChoices(record.contractTypeId ? [{ key: record.contractTypeId, text: record.contractTypeIdText }] : []),
				tryKind: record.subjectKind ?? "offer",
				versionRows: record.versions.map((v) => ({
					id: v.id, isShown: v.id === record.id, title: v.name, when: v.activatedAt ? this.getText("flowSince", [formatter.dateTime(v.activatedAt)]) : "", info: this.getText(`enum_workflowStatus_${v.status}`)
				}))
			});
			await editor.open(record.steps, record);
			if (record.canEdit) await this.loadContractTypes();
		},

		async loadChanges(id) {
			try {
				const { items } = await api.get(`api/data/workflows/${encodeURIComponent(id)}/changes`);
				if (String(id) === String(this._id)) this.getModel("list").setProperty("/changes", items.map((change) => this.describeChange(this.getResource("workflows"), this.inWords(change))));
			} catch (error) {
				this.showError(error);
			}
		},

		/** The history keeps the kind by its technical name. */
		inWords(change) {
			const { subjectKind } = change.changes;
			if (!subjectKind) return change;
			const words = (value) => value && this.getText(`enum_workflowKind_${value}`);
			return { ...change, changes: { ...change.changes, subjectKind: { from: words(subjectKind.from), to: words(subjectKind.to) } } };
		},

		typeChoices(items) { return [{ key: "", text: this.getText("flowEveryType") }, ...items.map(({ key, text }) => ({ key: String(key), text }))]; },
		async loadContractTypes() {
			const list = this.getModel("list");
			const { companyKey, contractTypeKey, contractTypes } = list.getData();
			const { items } = companyKey ? await api.get(`api/options/workflows/contractTypeId?companyCodeId=${companyKey}`) : { items: [] };
			if (companyKey !== list.getProperty("/companyKey")) return;
			const choices = this.typeChoices(items);
			const kept = contractTypeKey && !choices.some(({ key }) => key === contractTypeKey) && !list.getProperty("/isNew") ? contractTypes.find(({ key }) => key === contractTypeKey) : null;
			assign(list, { contractTypes: kept ? [...choices, kept] : choices, contractTypeKey: kept || choices.some(({ key }) => key === contractTypeKey) ? contractTypeKey : "" });
		},
		async onCompanyCode() {
			try { await this.loadContractTypes(); } catch (error) { this.showError(error); }
		},

		async onKind() {
			const { isNew, companyKey, kindKey } = this.getModel("list").getData();
			if (isNew) return;
			try { await (await this._editor).useKind(Number(companyKey), kindKey === "all" ? null : kindKey); } catch (error) { this.showError(error); }
		},

		// ---- What is on the screen ------------------------------------------------------------

		head() {
			const { name, kindKey, contractTypeKey } = this.getModel("list").getData();
			return { name: name.trim(), subjectKind: kindKey === "all" ? null : kindKey, contractTypeId: Number(contractTypeKey) || null };
		},
		async watch() {
			const editor = await this._editor;
			const { isNew, canEdit } = this.getModel("list").getData();
			const snapshot = () => JSON.stringify([this.head(), isNew ? this.getModel("list").getProperty("/companyKey") : editor.steps()]);
			const before = snapshot();
			this.watchChanges(canEdit ? () => snapshot() !== before : null);
		},
		/** What the check and the trial said is about the steps as they were then. */
		onChanged() { assign(this.getModel("list"), { findings: [], isChecked: false, tried: null }); },

		// ---- Saving ---------------------------------------------------------------------------

		/** Runs an action of the page, and shows what went wrong with it. */
		async run(work) {
			const list = this.getModel("list");
			assign(list, { busy: true, errors: {} });
			try {
				return await work();
			} catch (error) {
				if (error.findings) this.showFindings(error.findings);
				if (error.code === "warnings") { this.confirmWarnings(error); return undefined; }
				const rest = error.fields && this._editor ? (await this._editor).showErrors(error.fields) : error.fields ?? {};
				list.setProperty("/errors", rest);
				const onScreen = ["name", "companyCodeId", "subjectKind", "contractTypeId"];
				const isMarked = error.code === "invalid" && Object.keys(error.fields ?? {}).length > 0 && Object.keys(rest).every((name) => onScreen.includes(name));
				if (isMarked) MessageToast.show(this.getText("flowCorrect"));
				else this.showError(error);
				return undefined;
			} finally {
				list.setProperty("/busy", false);
			}
		},

		/** Saves the draft when something changed. What follows works on the saved one. */
		async saveDraft() {
			const { id, version, canEdit } = this.getModel("list").getData();
			if (!canEdit || !this.getOwnerComponent().hasUnsavedChanges?.()) return;
			const editor = await this._editor;
			const selected = editor.control.getModel("flow").getProperty("/items").findIndex((s) => s.id === editor.control.getModel("flow").getProperty("/selected"));
			const saved = await api.patch(`api/workflows/${id}`, { version, ...this.head(), steps: editor.steps() });
			// What was typed for a trial, and the history until it is loaded again, stay.
			const { tryKind, tryAmount, changes } = this.getModel("list").getData();
			await this.open(saved, editor);
			assign(this.getModel("list"), { tryKind: saved.subjectKind ?? tryKind, tryAmount, changes });
			this.loadChanges(id);
			editor.select(selected);
			await this.watch();
		},

		async onSave() {
			const { isNew, companyKey } = this.getModel("list").getData();
			if (!isNew) {
				await this.run(async () => {
					await this.saveDraft();
					MessageToast.show(this.getText("saved"));
				});
				return;
			}
			if (!companyKey) { this.getModel("list").setProperty("/errors", { companyCodeId: this.getText("requiredField") }); return; }
			const saved = await this.run(() => api.post("api/workflows", { companyCodeId: Number(companyKey), ...this.head() }));
			if (saved) this.goTo(saved.id, true);
		},

		goTo(id, replace = false) {
			this.watchChanges(null);
			this.getRouter().navTo("workflow", { id }, replace);
		},

		showFindings(findings) {
			assign(this.getModel("list"), {
				isChecked: true,
				findings: [...findings].sort((a, b) => a.severity.localeCompare(b.severity)).map((f) => ({ type: f.severity === "error" ? "Error" : "Warning", text: f.message }))
			});
			if (findings.length) this.byId("findings").getDomRef()?.scrollIntoView({ block: "center" });
		},
		onCheck() {
			return this.run(async () => {
				await this.saveDraft();
				this.showFindings((await api.get(`api/workflows/${this._id}/check`)).findings);
			});
		},

		onTry() {
			return this.run(async () => {
				await this.saveDraft();
				const list = this.getModel("list");
				const { id, companyCodeId, contractTypeKey, tryKind, tryAmount, currencyCode } = list.getData();
				const amount = tryAmount.replace(/[,\s]/g, "");
				if (!/^\d{1,15}(\.\d{1,4})?$/.test(amount)) { list.setProperty("/errors", { amount: this.getText("flowBadAmount") }); return; }
				const { steps } = await api.post("api/workflows/try", { workflowId: id, companyCodeId, subjectKind: tryKind, contractTypeId: Number(contractTypeKey) || null, amount });
				list.setProperty("/tried", {
					text: this.getText("flowTried", [`${currencyCode} ${formatter.rate(amount)}`]),
					steps: steps.map((s) => ({ title: `${s.stageNo}. ${s.name}`, people: s.people.length ? this.getText("flowTryPeople", [s.people.join(", ")]) : this.getText("flowTryNobody") }))
				});
			});
		},

		// ---- Steps of the workflow itself -----------------------------------------------------

		onActivate() {
			this.confirm(this.getText("flowActivateConfirm"), this.getText("flowActivate"), () => this.activate(false));
		},
		activate(acceptWarnings) {
			return this.run(async () => {
				await this.saveDraft();
				await api.post(`api/workflows/${this._id}/activate`, { version: this.getModel("list").getProperty("/version"), acceptWarnings });
				MessageToast.show(this.getText("flowActivated"));
				this.show(this._id);
			});
		},
		confirmWarnings(error) {
			const activate = this.getText("flowActivateAnyway");
			const lines = this.getModel("list").getProperty("/findings").map(({ text }) => `• ${text}`);
			MessageBox.warning([error.message, "", ...lines].join("\n"), {
				actions: [activate, MessageBox.Action.CANCEL], emphasizedAction: activate,
				onClose: (action) => { if (action === activate) this.activate(true); }
			});
		},
		async onChangeActive() {
			const draft = await this.run(() => api.post(`api/workflows/${this._id}/change`));
			if (draft) this.goTo(draft.id);
		},
		onOpenDraft() { this.goTo(this.getModel("list").getProperty("/draftId")); },
		onRetire() {
			this.confirm(this.getText("flowRetireConfirm"), this.getText("flowRetire"), () => this.run(async () => {
				await api.post(`api/workflows/${this._id}/retire`, { version: this.getModel("list").getProperty("/version") });
				MessageToast.show(this.getText("flowRetired"));
				this.show(this._id);
			}));
		},
		onDelete() {
			this.confirm(this.getText("deleteConfirm"), this.getText("delete"), () => this.run(async () => {
				await api.remove(`api/workflows/${this._id}`);
				this.watchChanges(null);
				MessageToast.show(this.getText("deleted"));
				this.toList();
			}));
		},
		onCopy() {
			this.confirmLeave(async () => {
				const { id, companyCodeId } = this.getModel("list").getData();
				const found = await this.run(() => api.get("api/options/workflows/companyCodeId"));
				if (!found) return;
				openChoice(this, {
					title: this.getText("flowCopy"), text: this.getText("flowCopyText"), label: this.getText("field_companyCodeId"), action: this.getText("copy"), field: "companyCodeId",
					items: found.items.filter(({ key }) => Number(key) !== companyCodeId),
					send: (key) => api.post(`api/workflows/${id}/copy`, { companyCodeId: Number(key) }),
					onDone: (copy) => this.goTo(copy.id)
				});
			});
		},
		onVersion(event) {
			const { id } = event.getSource().getBindingContext("list").getObject();
			this.confirmLeave(() => this.goTo(id));
		},

		toList() { this.getRouter().navTo("list", { resource: "workflows" }); }
	});
});
