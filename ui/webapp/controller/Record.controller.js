sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/base/cells",
	"lease/ui/base/DocumentTable",
	"lease/ui/base/RelatedTable",
	"lease/ui/base/ExtendDialog",
	"lease/ui/base/ExtensionTable",
	"lease/ui/base/PasswordDialog",
	"lease/ui/base/RecordDialog",
	"lease/ui/base/RecordForm",
	"lease/ui/base/TokenDialog",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/m/Button",
	"sap/m/Column",
	"sap/m/ColumnListItem",
	"sap/m/Label",
	"sap/m/Link",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/ObjectNumber",
	"sap/m/ObjectStatus",
	"sap/m/OverflowToolbar",
	"sap/m/Table",
	"sap/m/Text",
	"sap/m/Title",
	"sap/m/ToolbarSpacer",
	"sap/m/VBox",
	"sap/ui/layout/form/ColumnLayout",
	"sap/ui/layout/form/Form",
	"sap/ui/layout/form/FormContainer",
	"sap/ui/layout/form/FormElement",
	"sap/ui/model/json/JSONModel",
	"sap/uxap/ObjectPageSection",
	"sap/uxap/ObjectPageSubSection"
], (
	BaseController, api, cells, DocumentTable, RelatedTable, openExtendDialog, ExtensionTable, openPasswordDialog, openRecordDialog, RecordForm, openTokenDialog, assign, formatter, Button, Column, ColumnListItem, Label, Link,
	MessageBox, MessageToast, ObjectNumber, ObjectStatus, OverflowToolbar, Table, Text, Title, ToolbarSpacer, VBox, ColumnLayout, Form,
	FormContainer, FormElement, JSONModel, ObjectPageSection, ObjectPageSubSection
) => {
	"use strict";

	const PART_PAGE = 100;
	const BIG_FACTS = ["area", "percent", "int"];

	/** One page for every record type: key facts, fields, parts such as floors, and change history. */
	return BaseController.extend("lease.ui.controller.Record", {
		onInit() {
			const view = new JSONModel({ editing: false, busy: false, changes: [] });
			view.setSizeLimit(500);
			this.setModel(view, "view");
			this.setModel(new JSONModel({}), "rec");
			const parts = new JSONModel({});
			parts.setSizeLimit(10000);
			this.setModel(parts, "parts");
			this.getRouter().getRoute("record").attachPatternMatched((event) => {
				const { resource, id } = event.getParameter("arguments");
				this.show(resource, id);
			});
		},

		show(name, id) {
			const resource = this.getResource(name);
			if (!resource?.page) { this.getRouter().navTo("home", {}, true); return; }
			this.watchChanges(null);
			this._id = id;
			assign(this.getModel("view"), {
				editing: false, changes: [], title: "", subtitle: "", canEdit: false, canBlock: Boolean(resource.fields.isBlocked), canResetPassword: false, canRenew: false, canDelete: false, canCreateToken: false, hasToken: false, isUnusable: false,
				canExtendAll: name === "charts-of-accounts" && Boolean(this.getResource("gl-accounts")?.canExtend)
			});
			this.getModel("rec").setData({});
			this.getModel("parts").setData(Object.fromEntries(resource.children.map((part) => [part, { items: [], total: 0 }])));
			if (name !== this._name || resource !== this._resource) {
				this._name = name;
				this._resource = resource;
				this.build();
			}
			this._extensions?.clear();
			const page = this.byId("objectPage");
			page.setSelectedSection(null);
			this.load();
		},

		// ---- Building the page ------------------------------------------------------------

		/** Binds a control property to a field of the record, shown as people read it. */
		fieldText(name) {
			return { path: "rec>/", formatter: (record) => (record?.id === undefined ? "" : this.display(this._resource, name, record)) };
		},

		/** A reference opens the record it points to. Everything else is text. */
		readControls(name) {
			const { to } = this._resource.fields[name];
			if (!to || !this.getResource(to)) return [new Text({ text: this.fieldText(name), renderWhitespace: Boolean(this._resource.fields[name].multiline) })];
			// Without a value the link is only a dash. A second control for that would take up room of its own.
			return [new Link({
				text: this.fieldText(name), wrapping: true, enabled: `{= !!\${rec>/${name}} }`,
				press: () => this.openRecordOf(to, this.getModel("rec").getProperty(`/${name}`))
			})];
		},

		build() {
			const resource = this._resource;
			const breadcrumbs = this.byId("breadcrumbs");
			breadcrumbs.destroyLinks();
			if (resource.group === "configuration") breadcrumbs.addLink(new Link({ text: this.getText("configuration"), press: () => this.confirmLeave(() => this.toConfiguration()) }));
			breadcrumbs.addLink(new Link({ text: this.getText(`res_${this._name}`), press: () => this.onBack() }));

			const facts = this.byId("facts");
			facts.destroyItems();
			for (const name of resource.facts) {
				const label = new Label({ text: this.getText(`field_${name}`) });
				let controls;
				const { amount } = resource.fields[name];
				if (amount) {
					// An amount the role does not show says so. An empty one would look like nothing was entered.
					controls = [new Text({ text: this.fieldText(name), visible: { path: "rec>/hidden", formatter: (hidden) => !hidden?.includes(amount) } }), new Text({ text: this.getText("notInRole"), visible: { path: "rec>/hidden", formatter: (hidden) => Boolean(hidden?.includes(amount)) } })];
				} else if (cells.STATUS[name]) {
					const [state, icon] = cells.STATUS[name];
					controls = [new ObjectStatus({
						text: this.fieldText(name), state: { path: `rec>/${name}`, formatter: state }, icon: { path: `rec>/${name}`, formatter: icon }
					}).addStyleClass("sapMObjectStatusLarge")];
				} else if (BIG_FACTS.includes(resource.fields[name].type)) {
					controls = [new ObjectNumber({ number: this.fieldText(name) }).addStyleClass("sapMObjectNumberLarge")];
				} else controls = this.readControls(name);
				facts.addItem(new VBox({ items: [label, ...controls] }));
			}

			const wide = resource.sections.length > 1;
			const columns = wide ? 2 : 1;
			const readBox = this.byId("readBox");
			readBox.destroyItems();
			readBox.addItem(new Form({
				editable: false,
				layout: new ColumnLayout({ columnsM: columns, columnsL: columns, columnsXL: columns }),
				formContainers: resource.sections.map((section) => new FormContainer({
					title: wide ? this.getText(section.title) : "",
					formElements: section.fields.filter((name) => resource.fields[name].type !== "password" && !resource.fields[name].onlyNew)
						.map((name) => new FormElement({ label: this.getText(`field_${name}`), fields: this.readControls(name) }))
				}))
			}));

			this._form = new RecordForm(this, this._name, resource.sections);
			const editBox = this.byId("editBox");
			editBox.destroyItems();
			editBox.addItem(this._form.createContent({ forRecord: true, columns }));

			const page = this.byId("objectPage");
			(this._partSections || []).forEach((section) => { page.removeSection(section); section.destroy(); });
			this._partSections = resource.children.filter((part) => this.getResource(part)).map((part) => this.buildPart(part));
			// Partners have a part for this, because their settings differ by company code.
			this._extensions = null;
			if (resource.extended && !resource.children.includes("partner-companies")) this._partSections.push(this.buildExtensions());
			this._documents = null;
			if (resource.documents) this._partSections.push(this.buildDocuments());
			this._related = null;
			if (this._name === "partners") this._partSections.push(this.buildRelated());
			this._partSections.forEach((section, i) => page.insertSection(section, i + 1));
		},

		buildExtensions() {
			this._extensions = new ExtensionTable(this, { record: () => ({ resource: this._name, id: Number(this._id), title: this.getModel("view").getProperty("/title"), charts: this.chartsOf() }), onChanged: () => this.load() });
			return new ObjectPageSection({
				title: this.getText("companyCodes"), titleUppercase: false, showTitle: false,
				subSections: new ObjectPageSubSection({ blocks: this._extensions.table })
			});
		},

		buildDocuments() {
			this._documents = new DocumentTable(this, { path: () => `api/documents/${this._name}/${this._id}`, onChanged: () => this.load() });
			return new ObjectPageSection({
				title: this.getText("sectionDocuments"), titleUppercase: false, showTitle: false,
				subSections: new ObjectPageSubSection({ blocks: this._documents.table })
			});
		},

		buildRelated() {
			this._related = new RelatedTable(this);
			return new ObjectPageSection({
				title: this.getText("sectionRelated"), titleUppercase: false, showTitle: false,
				subSections: new ObjectPageSubSection({ blocks: this._related.table })
			});
		},

		buildPart(part) {
			const resource = this.getResource(part);
			const names = resource.columns.filter((name) => name !== resource.parent);
			const open = (event) => {
				const row = event.getSource().getBindingContext("parts").getObject();
				if (resource.page) this.getRouter().navTo("record", { resource: part, id: row.id });
				else if (row.canEdit) this.editPart(part, row);
			};
			const table = new Table({
				noDataText: this.getText("nothingYet"), popinLayout: "GridSmall", contextualWidth: "Auto", fixedLayout: false,
				headerToolbar: new OverflowToolbar({
					content: [
						new Title({ text: `{parts>/${part}/title}`, level: "H3" }), new ToolbarSpacer(),
						new Button({
							text: this.getText("add"), icon: "sap-icon://add", type: "Transparent", visible: `{= !!\${parts>/${part}/canAdd} }`,
							ariaLabelledBy: [], tooltip: this.getText("newTitle", [this.getText(`one_${part}`)]), press: () => this.editPart(part)
						})
					]
				}),
				columns: cells.columns(this, resource, names)
			});
			const rowCells = cells.cells(this, resource, names, "parts");
			if (resource.removable) {
				table.addColumn(new Column({ width: "3rem", header: new Text({ text: "" }) }));
				rowCells.push(new Button({
					icon: "sap-icon://delete", type: "Transparent", tooltip: this.getText("delete"), visible: "{parts>canDelete}",
					press: (event) => this.removePart(part, event.getSource().getBindingContext("parts").getObject())
				}));
			}
			const opens = resource.page ? "Navigation" : resource.addOnly ? "Inactive" : null;
			table.bindItems({
				path: `parts>/${part}/items`, templateShareable: false,
				template: new ColumnListItem({
					type: opens || { path: "parts>canEdit", formatter: (canEdit) => (canEdit ? "Active" : "Inactive") },
					vAlign: "Middle", cells: rowCells, press: open
				})
			});
			return new ObjectPageSection({
				title: this.getText(`res_${part}`), titleUppercase: false, showTitle: false,
				subSections: new ObjectPageSubSection({
					blocks: new VBox({
						items: [table, new Button({
							text: `{parts>/${part}/moreText}`, visible: `{= !!\${parts>/${part}/hasMore} }`, type: "Transparent", width: "100%",
							press: () => this.loadPart(part, true)
						})]
					})
				})
			});
		},

		// ---- Data -------------------------------------------------------------------------

		showRecord(record) {
			this.getModel("rec").setData(record);
			// An account assignment has no name; what it is for says enough.
			const purpose = this._name === "account-determinations"
				? [record.conditionTypeIdText ?? record.taxCodeIdText, record.spaceTypeIdText].filter(Boolean).join(", ") || this.getText(`enum_accountKey_${record.accountKey}`) : undefined;
			const title = record.name ?? record.displayName ?? purpose;
			assign(this.getModel("view"), {
				title, subtitle: record.code ?? record.email, canEdit: record.canEdit, isBlocked: Boolean(record.isBlocked),
				canRenew: this._name === "permits" && record.canEdit && Boolean(record.validTo) && ["valid", "expiring", "expired"].includes(record.permitStatus),
				canDelete: Boolean(record.canDelete),
				canCreateToken: this._name === "api-clients" && record.canEdit && !record.isBlocked, hasToken: this._name === "api-clients" && record.canEdit && Boolean(record.tokenCreatedOn),
				canResetPassword: this._name === "users" && record.canEdit && !record.isPlatform && record.id !== this.getSession().getProperty("/user/id")
			});
		},

		async load() {
			const view = this.getModel("view");
			const [name, id] = [this._name, this._id];
			const isCurrent = () => name === this._name && id === this._id;
			view.setProperty("/busy", true);
			try {
				const path = `api/data/${name}/${encodeURIComponent(id)}`;
				const [record, changes] = await Promise.all([api.get(path), api.get(`${path}/changes`)]);
				if (!isCurrent()) return;
				this.showRecord(record);
				view.setProperty("/changes", changes.items.map((change) => this.describeChange(this._resource, change)));
				await Promise.all([
					...this._resource.children.filter((part) => this.getResource(part)).map((part) => this.loadPart(part)),
					...(this._documents ? [this.loadDocuments()] : []), ...(this._extensions ? [this.loadExtensions()] : []), ...(this._related ? [this._related.show(name, id)] : [])
				]);
				if (!isCurrent()) return;
				const parts = this.getModel("parts").getProperty("/partner-companies/items");
				if (parts) view.setProperty("/isUnusable", this._resource.canExtend && !parts.length);
			} catch (error) {
				if (!isCurrent()) return;
				this.showError(error);
				if (error.status === 404 || error.status === 400) this.toList();
			} finally {
				if (isCurrent()) view.setProperty("/busy", false);
			}
		},

		async loadExtensions() {
			const [extensions, id] = [this._extensions, this._id];
			const result = await api.get(`api/data/${this._name}/${id}/extensions`);
			if (id !== this._id || extensions !== this._extensions) return;
			extensions.show(result);
			this.getModel("view").setProperty("/isUnusable", result.canExtend && !result.items.length);
		},

		chartsOf() { return this._name === "gl-accounts" ? [this.getModel("rec").getProperty("/chartOfAccountsId")] : []; },

		onExtend() {
			const title = this.getModel("view").getProperty("/title");
			openExtendDialog(this, { resource: this._name, ids: [Number(this._id)], charts: this.chartsOf(), title: this.getText("extendTitle", [title]), onDone: () => this.load() });
		},
		onExtendAll() {
			const title = this.getText("extendTitle", [this.getModel("view").getProperty("/title")]);
			openExtendDialog(this, { resource: "gl-accounts", chartOfAccountsId: Number(this._id), title, onDone: () => this.load() });
		},

		async loadDocuments() {
			const documents = this._documents;
			const id = this._id;
			const result = await api.get(`api/documents/${this._name}/${id}`);
			if (id === this._id && documents === this._documents) documents.show(result);
		},

		async loadPart(part, more = false) {
			const id = this._id;
			const resource = this.getResource(part);
			const model = this.getModel("parts");
			const before = more ? model.getProperty(`/${part}/items`) : [];
			const result = await api.get(`api/data/${part}?${resource.parent}=${id}&top=${PART_PAGE}&skip=${before.length}`);
			if (id !== this._id || !model.getProperty(`/${part}`)) return;
			const items = before.concat(result.items);
			// Settings per company code follow the rights in that company code, not those on the main record.
			const ownCompany = resource.companyScoped && resource.fields.companyCodeId;
			model.setProperty(`/${part}`, {
				items,
				title: this.getText("listTitle", [this.getText(`res_${part}`), result.total]),
				canAdd: resource.canCreate && (Boolean(ownCompany) || this.getModel("rec").getProperty("/canEdit")),
				hasMore: items.length < result.total,
				moreText: this.getText("showMore", [items.length, result.total])
			});
		},

		// ---- Parts ------------------------------------------------------------------------

		editPart(part, record) {
			const { parent } = this.getResource(part);
			openRecordDialog(this, {
				name: part, record, hidden: [parent], presets: record ? {} : { [parent]: Number(this._id) }, onSaved: () => { this.remind(); this.load(); }
			});
		},

		removePart(part, record) { this.confirmDelete(`api/data/${part}/${record.id}`, () => this.load()); },

		confirmDelete(path, onDone) {
			const remove = this.getText("delete");
			MessageBox.confirm(this.getText("deleteConfirm"), {
				actions: [remove, MessageBox.Action.CANCEL],
				emphasizedAction: remove,
				onClose: async (action) => {
					if (action !== remove) return;
					try {
						await api.remove(path);
						MessageToast.show(this.getText("deleted"));
						this.remind();
						onDone();
					} catch (error) {
						this.showError(error);
					}
				}
			});
		},

		// ---- Changing the record ----------------------------------------------------------

		toList() { this.getRouter().navTo("list", { resource: this._name }); },
		onBack() { this.confirmLeave(() => this.toList()); },

		stopEditing() {
			this.watchChanges(null);
			this.getModel("view").setProperty("/editing", false);
		},

		async onEdit() {
			try {
				await this._form.start({ record: this.getModel("rec").getData() });
			} catch (error) {
				this.showError(error);
				return;
			}
			this.getModel("view").setProperty("/editing", true);
			this.watchChanges(() => this._form.isDirty());
			this.byId("objectPage").setSelectedSection(this.byId("general"));
		},

		onCancel() { this.confirmLeave(() => this.stopEditing()); },

		async onSave() {
			const body = this._form.collect();
			if (!body) return;
			if (!Object.keys(body).length) { this.stopEditing(); return; }
			await this.save(body, "saved");
		},

		async save(body, message) {
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			try {
				const version = this.getModel("rec").getProperty("/version");
				this.showRecord(await api.patch(`api/data/${this._name}/${this._id}`, { ...body, version }));
				this.stopEditing();
				MessageToast.show(this.getText(message));
				this.remind();
				this.load();
			} catch (error) {
				view.setProperty("/busy", false);
				if (!view.getProperty("/editing") || !this._form.showErrors(error.fields || {})) this.showError(error);
			}
		},

		/** The numbers beside the menu entries may be different now. */
		remind() { this.getOwnerComponent().getEventBus().publish("reminders", "changed"); },

		/** A new permit that takes the place of this one. The old one stays readable and needs no more attention. */
		onRenew() {
			const { id, buildingId, spaceId, permitTypeId, issuedBy, validTo } = this.getModel("rec").getData();
			const next = new Date(`${validTo}T00:00:00Z`);
			next.setUTCDate(next.getUTCDate() + 1);
			openRecordDialog(this, {
				name: "permits", hidden: ["buildingId", "spaceId", "permitTypeId", "replacesId", "isClosed"],
				presets: { buildingId, permitTypeId, issuedBy, replacesId: id, validFrom: next.toISOString().slice(0, 10), ...(spaceId ? { spaceId } : {}) },
				onSaved: (permit) => { this.remind(); this.getRouter().navTo("record", { resource: "permits", id: permit.id }); }
			});
		},

		onDelete() { this.confirmDelete(`api/data/${this._name}/${this._id}`, () => this.toList()); },

		onBlock() {
			const { isBlocked, title } = this.getModel("view").getData();
			if (isBlocked) { this.save({ isBlocked: false }, "unblocked"); return; }
			const block = this.getText("blockAction");
			MessageBox.confirm(this.getText(this._name === "users" ? "blockUserConfirm" : "blockConfirm", [title]), {
				actions: [block, MessageBox.Action.CANCEL],
				emphasizedAction: block,
				onClose: (action) => { if (action === block) this.save({ isBlocked: true }, "blocked"); }
			});
		},

		async changeToken(send, onDone) {
			try {
				onDone(await send(`api/api-clients/${this._id}/token`));
				this.load();
			} catch (error) {
				this.showError(error);
			}
		},
		confirmToken(text, action, run) {
			MessageBox.confirm(text, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen) => { if (chosen === action) run(); } });
		},
		onToken() {
			const { hasToken, title } = this.getModel("view").getData();
			const create = () => this.changeToken(api.post, ({ token }) => openTokenDialog(this, title, token));
			if (hasToken) this.confirmToken(this.getText("replaceTokenConfirm"), this.getText("createToken"), create);
			else create();
		},
		onRemoveToken() {
			this.confirmToken(this.getText("removeTokenConfirm"), this.getText("removeToken"), () => this.changeToken(api.remove, () => MessageToast.show(this.getText("tokenRemoved"))));
		},

		onResetPassword() {
			openPasswordDialog(this, {
				title: this.getText("resetPassword"),
				intro: this.getText("resetPasswordText", [this.getModel("view").getProperty("/title")]),
				newLabel: this.getText("startingPassword"),
				send: ({ password }) => api.post(`api/users/${this._id}/password`, { password }),
				onDone: () => { MessageToast.show(this.getText("passwordReset")); this.load(); }
			});
		}
	});
});
