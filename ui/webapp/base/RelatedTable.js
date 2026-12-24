sap.ui.define([
	"lease/ui/base/api", "lease/ui/model/formatter", "sap/m/Column", "sap/m/ColumnListItem", "sap/m/ObjectStatus", "sap/m/Table", "sap/m/Text", "sap/m/Title", "sap/m/OverflowToolbar", "sap/ui/model/json/JSONModel"
], (api, formatter, Column, ColumnListItem, ObjectStatus, Table, Text, Title, OverflowToolbar, JSONModel) => {
	"use strict";

	/** Name, texts, colors and icons of the status of each kind. */
	const STATUS = {
		offers: ["offerStatus", formatter.offerState, formatter.offerIcon], contracts: ["contractStatus", formatter.contractState, formatter.contractIcon],
		changes: ["changeStatus", formatter.changeState, formatter.changeIcon], journals: ["journalKind", () => "None", () => ""]
	};
	const kindOf = ({ resource, changeKind }) => (changeKind ? "changes" : resource);

	/** The documents that belong to a partner, offer or contract, each with a way to its page. */
	return class RelatedTable {
		constructor(controller) {
			const text = (key, args) => controller.getText(key, args);
			const column = (key, more = { minScreenWidth: "Tablet", demandPopin: true }) => new Column({ header: new Text({ text: text(key) }), ...more });
			const bound = (get) => ({ path: "related>", formatter: (row) => (row ? get(row, STATUS[kindOf(row)]) : undefined) });
			this.model = new JSONModel({ items: [] });
			this.model.setSizeLimit(500);
			this.table = new Table({
				noDataText: text("noRelated"), popinLayout: "GridSmall", contextualWidth: "Auto", fixedLayout: false, growing: true, growingThreshold: 20,
				headerToolbar: new OverflowToolbar({ content: [new Title({ text: { path: "related>/items", formatter: (items) => (items?.length ? text("listTitle", [text("sectionRelated"), items.length]) : text("sectionRelated")) }, level: "H2" })] }),
				columns: [column("colDocument", {}), column("field_code", {}), column("field_companyCode"), column("colFrom"), column("field_offerStatus", {})]
			});
			this.table.setModel(this.model, "related");
			this.table.bindItems({
				path: "related>/items",
				template: new ColumnListItem({
					type: "Navigation", vAlign: "Middle",
					press: (event) => { controller.openDocument(event.getSource().getBindingContext("related").getObject()); },
					cells: [
						new Text({ text: bound(({ resource, changeKind }) => text(changeKind ? `enum_changeKind_${changeKind}` : `one_${resource}`)) }),
						new Text({ text: "{related>code}", wrapping: false }), new Text({ text: "{related>companyCode}" }),
						new Text({ text: bound(({ date }) => formatter.date(date)), wrapping: false }),
						new ObjectStatus({ text: bound(({ status }, [name]) => text(`enum_${name}_${status}`)), state: bound(({ status }, [, state]) => state(status)), icon: bound(({ status }, [, , icon]) => icon(status)) })
					]
				})
			});
		}

		/** @param {string} [resource] nothing to show without it */
		async show(resource, id) {
			const request = {};
			this._request = request;
			this.model.setData({ items: [] });
			if (!resource) return;
			const { items } = await api.get(`api/related/${resource}/${encodeURIComponent(id)}`);
			if (request === this._request) this.model.setData({ items });
		}
	};
});
