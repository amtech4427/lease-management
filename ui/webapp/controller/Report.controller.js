sap.ui.define([
	"lease/ui/base/ReportPage",
	"lease/ui/base/api",
	"lease/ui/base/reportFilter",
	"lease/ui/model/assign",
	"sap/m/Label",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/VBox"
], (ReportPage, api, reportFilter, assign, Label, MessageBox, MessageToast, VBox) => {
	"use strict";

	/** A saved report. Its filters can be changed for a look, without changing the report. */
	return ReportPage.extend("lease.ui.controller.Report", {
		onInit() { this.startPage("report", { hasResult: false }); },

		async show({ id }) {
			if (!this.getResource("reports")) { this.getRouter().navTo("home", {}, true); return; }
			// The list's Create button ends up here.
			if (id === "new") { this.getRouter().navTo("reportBuilder", { id }, true); return; }
			this._id = id;
			this._definition = null;
			this.showNothing();
			const list = this.getModel("list");
			assign(list, { name: "", description: "", busy: false, canEdit: false, hasFilters: false });
			if (!(await this.readyCompanies()) || id !== this._id) return;
			list.setProperty("/busy", true);
			try {
				const [record] = await Promise.all([api.get(`api/reports/${encodeURIComponent(id)}`), this.loadMeta()]);
				if (id !== this._id) return;
				this._definition = record.definition;
				this._version = record.version;
				assign(list, { name: record.name, description: record.description ?? "", canEdit: record.canEdit, hasFilters: record.definition.filters.length > 0 });
				this.buildFilters();
				await this.load();
			} catch (error) {
				if (id !== this._id) return;
				this.showError(error);
				this.toList();
			} finally {
				if (id === this._id) list.setProperty("/busy", false);
			}
		},

		async load() { if (this._definition) await this.run(this._definition); },

		buildFilters() {
			const box = this.byId("filters");
			box.destroyItems();
			this._definition.filters.forEach((filter, i) => {
				// A field this role does not show. Running the report says so.
				if (!this._meta.sources[this._definition.source].fields[filter.field]) return;
				const control = reportFilter.create(this, {
					meta: this._meta, source: this._definition.source, filter,
					onChange: (changed) => {
						this._definition = { ...this._definition, filters: this._definition.filters.map((f, at) => (at === i ? changed : f)) };
						this.load();
					}
				});
				// The label belongs to the first field, also where a filter has two.
				const first = control.getItems && control.isA("sap.m.FlexBox") ? control.getItems()[0] : control;
				box.addItem(new VBox({ items: [new Label({ text: this.fieldText(filter.field), labelFor: first }), control] }).addStyleClass("leaseFilter"));
			});
		},

		onDownload() { this.downloadReport(this.getModel("list").getProperty("/name"), this._definition); },
		onEdit() { this.getRouter().navTo("reportBuilder", { id: this._id }); },
		onDelete() {
			const remove = this.getText("delete");
			MessageBox.confirm(this.getText("deleteReport", [this.getModel("list").getProperty("/name")]), {
				actions: [remove, MessageBox.Action.CANCEL], emphasizedAction: remove,
				onClose: async (action) => {
					if (action !== remove) return;
					try {
						await api.remove(`api/reports/${this._id}`);
						MessageToast.show(this.getText("deleted"));
						this.toList();
					} catch (error) {
						this.showError(error);
					}
				}
			});
		},
		toList() { this.getRouter().navTo("list", { resource: "reports" }); }
	});
});
