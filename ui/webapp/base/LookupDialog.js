sap.ui.define([
	"lease/ui/base/api",
	"lease/ui/model/assign",
	"sap/m/Button",
	"sap/m/Column",
	"sap/m/ColumnListItem",
	"sap/m/Dialog",
	"sap/m/SearchField",
	"sap/m/Table",
	"sap/m/Text",
	"sap/m/VBox",
	"sap/ui/Device",
	"sap/ui/model/json/JSONModel"
], (api, assign, Button, Column, ColumnListItem, Dialog, SearchField, Table, Text, VBox, Device, JSONModel) => {
	"use strict";

	const WAIT = 250;

	/**
	 * Finds one entry of a list that is too long for a dropdown, such as business partners. The server searches, and sends a page at a time.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {string} options.path the list, as `<record type>/<field>`
	 * @param {string[]} options.columns columns to show, from the description of the field
	 * @param {string} options.title name of the field
	 * @param {object} [options.query] values other fields already have, which narrow the list
	 * @param {boolean} [options.canClear] offers to choose nothing
	 * @param {function} options.onChoose called with the entry, or with null after clearing
	 */
	return (controller, { path, columns, title, query = {}, canClear = false, onChoose }) => {
		const text = (key, args) => controller.getText(key, args);
		const model = new JSONModel({ items: [], total: 0, busy: true });
		let request = 0;
		let timer;

		const load = async (more = false) => {
			clearTimeout(timer);
			request += 1;
			const own = request;
			const before = more ? model.getProperty("/items") : [];
			assign(model, { busy: true });
			try {
				const { items, total } = await api.get(`api/options/${path}?${new URLSearchParams({ ...query, search: search.getValue().trim(), skip: before.length })}`);
				if (own !== request || dialog.isDestroyed()) return;
				const all = before.concat(items);
				assign(model, { items: all, total, hasMore: all.length < total, moreText: text("showMore", [all.length, total]) });
			} catch (error) {
				if (own === request && !dialog.isDestroyed()) controller.showError(error);
			} finally {
				if (own === request && !dialog.isDestroyed()) assign(model, { busy: false });
			}
		};
		const choose = (entry) => { dialog.close(); onChoose(entry); };

		const search = new SearchField({
			width: "100%", placeholder: text("lookupSearch", [columns.map((name) => text(`field_${name}`).toLowerCase()).join(", ")]), search: () => load(),
			liveChange: () => { clearTimeout(timer); timer = setTimeout(() => load(), WAIT); }
		});
		const table = new Table({
			noDataText: { parts: ["look>/busy"], formatter: (busy) => text(busy ? "loading" : "lookupNothing") }, popinLayout: "GridSmall", contextualWidth: "Auto", fixedLayout: false, sticky: ["ColumnHeaders"],
			busyIndicatorDelay: 300, busy: "{look>/busy}",
			// The first two columns say enough on a phone; the others move below them.
			columns: columns.map((name, i) => new Column({ header: new Text({ text: text(`field_${name}`) }), ...(i > 1 ? { minScreenWidth: "Tablet", demandPopin: true } : {}) })),
			items: {
				path: "look>/items", templateShareable: false,
				template: new ColumnListItem({
					type: "Active", vAlign: "Middle", press: (event) => choose(event.getSource().getBindingContext("look").getObject()),
					cells: columns.map((name) => new Text({ text: { path: `look>${name}`, formatter: controller.formatter.orDash } }))
				})
			}
		});
		const dialog = new Dialog({
			title: text("lookupTitle", [title]), contentWidth: "48rem", contentHeight: "32rem", stretch: Device.system.phone, initialFocus: search, resizable: true, draggable: true,
			content: new VBox({
				items: [search, table, new Button({ text: "{look>/moreText}", visible: "{= !!${look>/hasMore} }", type: "Transparent", width: "100%", press: () => load(true) })]
			}).addStyleClass("sapUiSmallMargin"),
			buttons: [
				...(canClear ? [new Button({ text: text("lookupClear"), press: () => choose(null) })] : []),
				new Button({ text: text("cancel"), press: () => dialog.close() })
			],
			afterClose: () => { clearTimeout(timer); dialog.destroy(); }
		});
		dialog.setModel(model, "look");
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
		load();
	};
});
