sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/base/cells",
	"lease/ui/base/CompanySelection",
	"lease/ui/base/companyChoice",
	"lease/ui/base/companyPages",
	"lease/ui/base/ExtendDialog",
	"lease/ui/base/LookupDialog",
	"lease/ui/base/LookupInput",
	"lease/ui/base/RecordDialog",
	"lease/ui/base/UploadDialog",
	"lease/ui/model/assign",
	"sap/m/ActionSheet",
	"sap/m/Button",
	"sap/m/ColumnListItem",
	"sap/m/ComboBox",
	"sap/m/Input",
	"sap/m/Label",
	"sap/m/SearchField",
	"sap/m/Select",
	"sap/m/VariantItem",
	"sap/m/VBox",
	"sap/m/ViewSettingsDialog",
	"sap/m/ViewSettingsItem",
	"sap/ui/Device",
	"sap/ui/core/Item",
	"sap/ui/model/json/JSONModel"
], (
	BaseController, api, cells, CompanySelection, companyChoice, companyPages, openExtendDialog, openLookup, LookupInput, openRecordDialog, openUploadDialog, assign, ActionSheet, Button, ColumnListItem, ComboBox, Input, Label, SearchField,
	Select, VariantItem, VBox, ViewSettingsDialog, ViewSettingsItem, Device, Item, JSONModel
) => {
	"use strict";

	const PAGE_SIZE = 50;
	const STANDARD = "standard";
	/** Transactions of one company code, which is chosen before their page opens. */
	const TRANSACTIONS = ["offers", "posting-runs", "exports"];
	// The status filter asks active or blocked; the stored field is yes or no.
	const queryName = (name) => (name === "isBlocked" ? "status" : name);

	/** One list page for every record type, rebuilt from its description when the type changes. */
	return BaseController.extend("lease.ui.controller.List", {
		...companyPages,

		onInit() {
			this._request = 0;
			this._remembered = {};
			// On a phone the filters would push the list off the screen.
			this.byId("page").setHeaderExpanded(!Device.system.phone);
			const model = new JSONModel({ items: [], filters: {}, options: {}, texts: {}, busy: false });
			model.setSizeLimit(2000);
			this.setModel(model, "list");
			this.getRouter().getRoute("list").attachPatternMatched((event) => this.show(event.getParameter("arguments").resource));
		},

		async show(name) {
			const resource = this.getResource(name);
			if (!resource?.page) { this.getRouter().navTo("home", {}, true); return; }
			// Filters another page asked for, when this list shows what a number there counted.
			const { listStart } = this.getOwnerComponent();
			const start = listStart?.resource === name ? listStart : null;
			this.getOwnerComponent().listStart = null;
			// The description changes when an administrator connects an ERP, so the same name is not enough.
			if (name === this._name && resource === this._resource) {
				if (start) this.startWith(start);
				if (await this.readyCompanies()) this.load();
				return;
			}
			if (this._name) this._remembered[this._name] = { state: this.getState(), viewKey: this.byId("views").getSelectedKey() };
			this._name = name;
			this._resource = resource;
			const canCreateHere = resource.canCreate;
			assign(this.getModel("list"), {
				items: [], filters: {}, options: {}, texts: {}, hasMore: false, title: "", heading: this.getText(`res_${name}`),
				isConfiguration: resource.group === "configuration", canCreate: canCreateHere, canExtend: Boolean(resource.canExtend), selectedCount: 0, canUpload: resource.upload
			});
			this.setState({ filters: {}, sort: "", descending: false });
			this.buildFilters();
			this.buildTable();
			this._sortDialog?.destroy();
			this._sortDialog = null;
			const [isReady] = await Promise.all([this.readyCompanies(), this.loadViews()]);
			if (name !== this._name) return;
			if (start) this.startWith(start);
			if (isReady) this.load();
		},

		startWith({ filters }) {
			this.setState({ filters });
			this.byId("views").setSelectedKey(STANDARD);
		},

		companyPage() { return this.hasCompanies() ? `list-${this._name}` : null; },
		/** Setup is about the client as a whole. */
		startsWithAll() { return this._resource.group === "configuration"; },

		// ---- Building the page ------------------------------------------------------------

		buildFilters() {
			const box = this.byId("filters");
			box.destroyItems();
			this._optionsFor = null;
			const add = (label, control) => box.addItem(new VBox({ items: [new Label({ text: label, labelFor: control }), control] }).addStyleClass("leaseFilter"));
			const reload = () => this.onFilter();
			if (this.hasCompanies()) {
				const companies = new CompanySelection({ page: this.companyPage(), change: () => this.onChangeCompanies() });
				// What is extended to no company code cannot belong to the chosen ones.
				companies.bindProperty("visible", { parts: ["session>/companyCodes", "list>/filters/notExtended"], formatter: (companyCodes, notExtended) => companyCodes?.length > 1 && !notExtended });
				box.addItem(companies);
			}
			if (this._resource.search) add(this.getText("filterSearch"), new SearchField({ value: "{list>/filters/search}", search: reload }));
			for (const name of this._resource.filters) {
				const field = this._resource.fields[name];
				const path = `{list>/filters/${queryName(name)}}`;
				const label = this.getText(`field_${name}`);
				if (field.lookup) {
					add(label, new LookupInput({
						value: `{list>/texts/${name}}`, width: "100%", placeholder: this.getText("all"),
						valueHelpRequest: () => openLookup(this, {
							path: `${this._name}/${name}`, columns: field.lookup, title: label, query: Object.fromEntries(this.companyQuery({ includeBlocked: "true" })), canClear: Boolean(this.getModel("list").getProperty(`/filters/${name}`)),
							onChoose: (entry) => {
								this.getModel("list").setProperty(`/filters/${name}`, entry ? String(entry.key) : "");
								this.getModel("list").setProperty(`/texts/${name}`, entry?.text ?? "");
								reload();
							}
						})
					}));
				} else if (field.type === "ref") {
					add(label, new ComboBox({
						selectedKey: path, width: "100%", showClearIcon: true, change: reload,
						items: { path: `list>/options/${name}`, templateShareable: false, template: new Item({ key: "{list>key}", text: "{list>text}" }) }
					}).setFilterFunction((term, item) => item.getText().toLowerCase().includes(term.toLowerCase())));
				} else if (field.type === "enum" || field.type === "bool") {
					const choices = name === "isBlocked"
						? [["active", "statusActive"], ["blocked", "statusBlocked"]]
						: field.values.map((value) => [value, `enum_${name}_${value}`]);
					add(label, new Select({
						selectedKey: path, width: "100%", change: reload,
						items: [new Item({ key: "", text: this.getText("all") }), ...choices.map(([key, text]) => new Item({ key, text: this.getText(text) }))]
					}));
				} else add(label, new Input({ value: path, change: reload }));
			}
			if (this._resource.canExtend) add(this.getText("extensionFilter"), new Select({
				selectedKey: "{list>/filters/notExtended}", width: "100%", change: reload,
				items: [new Item({ key: "", text: this.getText("all") }), new Item({ key: "true", text: this.getText("notExtended") })]
			}));
			box.addItem(new Button({ text: this.getText("clear"), type: "Transparent", press: () => this.onClear() }));
		},

		/** Records that belong to a company code, or can be extended to some. */
		hasCompanies() { return this._name !== "company-codes" && Boolean(this._resource.companyScoped || this._resource.extended); },

		/** What the filters offer follows the company codes. Loaded again only when these changed. */
		loadAllOptions() {
			const query = String(this.companyQuery({ includeBlocked: "true" }));
			if (this._optionsFor === `${this._name}?${query}`) return;
			this._optionsFor = `${this._name}?${query}`;
			for (const field of this._resource.filters.filter((f) => this._resource.fields[f].type === "ref" && !this._resource.fields[f].lookup)) this.loadOptions(field, query);
		},

		async loadOptions(field, query) {
			const [name, wanted, list] = [this._name, this._optionsFor, this.getModel("list")];
			try {
				let { items } = await api.get(`api/options/${name}/${field}?${query}`);
				const chosen = list.getProperty(`/filters/${field}`);
				// An entry of another company code still filters, so it has to stay visible.
				if (chosen && !items.some((i) => String(i.key) === chosen)) items = [...(await api.get(`api/options/${name}/${field}?includeBlocked=true`)).items.filter((i) => String(i.key) === chosen), ...items];
				if (wanted !== this._optionsFor) return;
				list.setProperty(`/options/${field}`, items.map((i) => ({ ...i, key: String(i.key) })));
				list.setProperty("/filterSummary", this.summary());
			} catch (error) {
				this.showError(error);
			}
		},

		buildTable() {
			const table = this.byId("table");
			const names = this._resource.columns;
			table.unbindItems();
			table.destroyColumns();
			cells.columns(this, this._resource, names).forEach((column) => table.addColumn(column));
			table.setMode(this._resource.canExtend ? "MultiSelect" : "None");
			table.bindItems({
				path: "list>/items",
				templateShareable: false,
				template: new ColumnListItem({
					type: "Navigation", vAlign: "Middle", selected: "{list>selected}", cells: cells.cells(this, this._resource, names, "list"),
					press: (event) => this.open(event.getSource().getBindingContext("list").getProperty("id"))
				})
			});
		},

		open(id) {
			// Offers and contracts have pages of their own, whose routes need no resource.
			if (this._resource.ownPage) this.getRouter().navTo(this._resource.ownPage, { id });
			else this.getRouter().navTo("record", { resource: this._name, id });
		},

		// ---- Filters, sorting and saved views ---------------------------------------------

		getState() {
			const filters = Object.fromEntries(Object.entries(this.getModel("list").getProperty("/filters"))
				.map(([key, value]) => [key, (value || "").trim()]).filter(([, value]) => value));
			return { filters, ...this._sort };
		},

		setState({ filters = {}, sort = "", descending = false }) {
			this.getModel("list").setProperty("/filters", { search: "", ...filters });
			this._sort = { sort, descending };
			this.showTexts();
		},

		/** Saved views keep the entries of search dialogs by their ids, so their texts are asked for. */
		async showTexts() {
			const [name, list] = [this._name, this.getModel("list")];
			const chosen = list.getProperty("/filters");
			list.setProperty("/texts", {});
			for (const field of this._resource.filters.filter((f) => this._resource.fields[f].lookup && chosen[f])) {
				try {
					const { items } = await api.get(`api/options/${name}/${field}?id=${encodeURIComponent(chosen[field])}&includeBlocked=true`);
					if (name !== this._name || list.getProperty(`/filters/${field}`) !== chosen[field]) return;
					list.setProperty(`/texts/${field}`, items[0]?.text ?? "");
					list.setProperty("/filterSummary", this.summary());
				} catch (error) {
					this.showError(error);
				}
			}
		},

		query() {
			const { filters, sort, descending } = this.getState();
			const query = filters.notExtended ? new URLSearchParams(filters) : this.companyQuery(filters);
			if (sort) query.set("sort", sort);
			if (descending) query.set("descending", "true");
			return query;
		},

		async loadViews() {
			const name = this._name;
			let items = [];
			try {
				({ items } = await api.get(`api/views?resource=${name}`));
			} catch (error) {
				this.showError(error);
			}
			if (name !== this._name) return;
			this._views = new Map(items.map((view) => [String(view.id), view]));
			this.showViews();
			const remembered = this._remembered[name];
			const chosen = items.find((view) => view.isDefault);
			if (remembered) this.setState(remembered.state);
			else if (chosen) this.setState(chosen.settings);
			const key = remembered?.viewKey ?? (chosen ? String(chosen.id) : STANDARD);
			this.byId("views").setSelectedKey(this._views.has(key) ? key : STANDARD);
			this.markView();
		},

		showViews() {
			const control = this.byId("views");
			control.destroyItems();
			control.addItem(new VariantItem({ key: STANDARD, title: this.getText("standardView"), rename: false, remove: false, changeable: false }));
			for (const [key, view] of this._views) control.addItem(new VariantItem({ key, title: view.name, rename: true, remove: true, changeable: true }));
			const chosen = [...this._views].find(([, view]) => view.isDefault);
			control.setDefaultKey(chosen ? chosen[0] : STANDARD);
		},

		viewSettings(key) { return this._views.get(key)?.settings ?? { filters: {} }; },

		/** Shows that the filters differ from the selected view. */
		markView() {
			const plain = ({ filters = {}, sort = "", descending = false }) =>
				JSON.stringify([Object.entries(filters).filter(([, v]) => v).sort(), sort, descending]);
			const control = this.byId("views");
			control.setModified(plain(this.getState()) !== plain(this.viewSettings(control.getSelectedKey())));
		},

		onViewSelect(event) {
			this.setState(this.viewSettings(event.getParameter("key")));
			this.load();
		},

		async onViewSave(event) {
			const { name, overwrite, key, def } = event.getParameters();
			const settings = this.getState();
			try {
				const view = overwrite
					? await api.patch(`api/views/${key}`, { settings, ...(def ? { isDefault: true } : {}) })
					: await api.post("api/views", { resource: this._name, name, settings, isDefault: Boolean(def) });
				if (view.isDefault) for (const other of this._views.values()) other.isDefault = false;
				this._views.set(String(view.id), view);
				this.showViews();
				this.byId("views").setSelectedKey(String(view.id));
			} catch (error) {
				this.showError(error);
				this.showViews();
				this.byId("views").setSelectedKey(STANDARD);
			}
			this.markView();
		},

		async onViewManage(event) {
			const { renamed = [], deleted = [], def } = event.getParameters();
			const selected = this.byId("views").getSelectedKey();
			try {
				for (const key of deleted) await api.remove(`api/views/${key}`);
				for (const { key, name } of renamed) await api.patch(`api/views/${key}`, { name });
				if (def !== undefined) {
					const old = [...this._views].find(([key, view]) => view.isDefault && !deleted.includes(key));
					if (this._views.has(def)) await api.patch(`api/views/${def}`, { isDefault: true });
					else if (old) await api.patch(`api/views/${old[0]}`, { isDefault: false });
				}
			} catch (error) {
				this.showError(error);
			}
			this._remembered[this._name] = { state: this.getState(), viewKey: selected };
			await this.loadViews();
		},

		onFilter() { this.load(); },

		onClear() {
			this.setState({ ...this._sort, filters: {} });
			this.load();
		},

		onSort() {
			if (!this._sortDialog) {
				const names = [...new Set([this._resource.sort, ...this._resource.columns])].filter((n) => this._resource.fields[n]);
				const selected = this._sort.sort || this._resource.sort;
				this._sortDialog = new ViewSettingsDialog({
					sortDescending: this._sort.descending,
					sortItems: names.map((key) => new ViewSettingsItem({ key, text: this.getText(`field_${key}`), selected: key === selected })),
					confirm: (event) => {
						this._sort = { sort: event.getParameter("sortItem").getKey(), descending: event.getParameter("sortDescending") };
						this.load();
					}
				});
				this.getView().addDependent(this._sortDialog);
			}
			this._sortDialog.open();
		},

		// ---- Data -------------------------------------------------------------------------

		/** Loads the first page, or the next one when `more` is set. Late answers to old requests are ignored. */
		async load({ more = false } = {}) {
			const list = this.getModel("list");
			const name = this._name;
			const items = list.getProperty("/items");
			const query = this.query();
			query.set("top", PAGE_SIZE);
			query.set("skip", more ? items.length : 0);
			this.markView();
			list.setProperty("/filterSummary", this.summary());
			this.loadAllOptions();

			this._request += 1;
			const request = this._request;
			list.setProperty("/busy", true);
			try {
				const result = await api.get(`api/data/${name}?${query}`);
				if (request !== this._request) return;
				const all = more ? items.concat(result.items) : result.items;
				assign(list, {
					items: all, selectedCount: all.filter((item) => item.selected).length,
					title: this.getText("listTitle", [this.getText(`res_${name}`), result.total]),
					hasMore: all.length < result.total,
					moreText: this.getText("showMore", [all.length, result.total])
				});
			} catch (error) {
				if (request === this._request) this.showError(error);
			} finally {
				if (request === this._request) list.setProperty("/busy", false);
			}
		},

		/** Active filters in words, shown while the filter area is folded away. */
		summary() {
			const { filters } = this.getState();
			const chosen = this.companyPage() && this.hasSeveralCompanies() && !filters.notExtended && this.chosenCompanies();
			return [chosen && CompanySelection.describe(chosen, this.getSession().getProperty("/companyCodes"), this.getText("allCompanyCodes"), this.getOwnerComponent().getModel("i18n").getProperty("moreCompanies")), ...Object.entries(filters).map(([key, value]) => {
				if (key === "notExtended") return this.getText("notExtended");
				if (key === "status") return this.getText(value === "blocked" ? "statusBlocked" : "statusActive");
				const field = this._resource.fields[key];
				if (field?.type === "enum") return this.getText(`enum_${key}_${value}`);
				if (field?.lookup) return this.getModel("list").getProperty(`/texts/${key}`);
				if (field?.type === "ref") return this.getModel("list").getProperty(`/options/${key}`)?.find((i) => i.key === value)?.text;
				return value;
			})].filter(Boolean).join(", ");
		},

		onMore() { this.load({ more: true }); },

		onCreate() {
			if (TRANSACTIONS.includes(this._name)) { this.startTransaction(); return; }
			if (this._resource.ownPage) { this.open("new"); return; }
			const ids = this.companyIds();
			const { filters } = this.getState();
			const presets = {};
			for (const [name, field] of Object.entries(this._resource.fields)) if (field.type === "ref" && filters[name]) presets[name] = filters[name];
			if (ids?.length === 1) for (const name of ["companyCodeId", "extendTo"]) if (this._resource.fields[name]) presets[name] = ids[0];
			const isCompany = this._name === "company-codes";
			// The first company code could do nothing without types and tax codes.
			if (isCompany) presets.startWith = this.getSession().getProperty("/companyCodes").length ? "none" : "all";
			openRecordDialog(this, { name: this._name, presets, onSaved: (record) => { this.getOwnerComponent().getEventBus().publish(isCompany ? "session" : "reminders", isCompany ? "resources" : "changed"); this.open(record.id); } });
		},

		async startTransaction() {
			const company = await companyChoice.chooseCompany(this, this._name);
			if (company) this.getRouter().navTo(this._resource.ownPage, { id: "new", "?query": { companyCode: company.key } });
		},

		onSelect() { this.getModel("list").setProperty("/selectedCount", this.getModel("list").getProperty("/items").filter((item) => item.selected).length); },

		/** Accounts can only go to company codes that use their chart of accounts. */
		chartsOf(ids) {
			if (this._name !== "gl-accounts") return [];
			return [...new Set(this.getModel("list").getProperty("/items").filter((item) => ids.includes(item.id)).map((item) => item.chartOfAccountsId))];
		},

		onExtend() {
			const ids = this.getModel("list").getProperty("/items").filter((item) => item.selected).map((item) => item.id);
			openExtendDialog(this, { resource: this._name, ids, charts: this.chartsOf(ids), title: this.getText("extendTitle", [this.getText("listTitle", [this.getText(`res_${this._name}`), ids.length])]), onDone: () => this.load() });
		},

		/** Runs `use` for this list, or asks first when it has parts with files of their own, such as asking rents. */
		chooseFileType(button, use) {
			const parts = this._resource.children.filter((part) => this.getResource(part)?.upload);
			if (!parts.length) { use(this._name); return; }
			const sheet = new ActionSheet({
				buttons: [this._name, ...parts].map((name) => new Button({ text: this.getText(`res_${name}`), press: () => use(name) })),
				afterClose: () => sheet.destroy()
			});
			this.getView().addDependent(sheet);
			sheet.openBy(button);
		},

		onDownload(event) {
			this.chooseFileType(event.getSource(), async (name) => {
				// Filters of this list do not exist on its parts; the company codes do, unless the list ignores them too.
				const query = name === this._name ? this.query()
					: this.getResource(name).companyScoped || (this.getResource(name).extended && !this.getState().filters.notExtended) ? this.companyQuery() : "";
				try {
					await api.download(`api/files/${name}?${query}`, `${name}.xlsx`);
				} catch (error) {
					this.showError(error);
				}
			});
		},

		onUpload(event) { this.chooseFileType(event.getSource(), (name) => openUploadDialog(this, name, () => this.load())); }
	});
});
