sap.ui.define([
	"sap/m/Button",
	"sap/m/Dialog",
	"sap/m/Label",
	"sap/m/Select",
	"sap/m/Text",
	"sap/m/VBox",
	"sap/ui/core/Item",
	"sap/ui/unified/FileUploader",
	"lease/ui/base/api"
], (Button, Dialog, Label, Select, Text, VBox, Item, FileUploader, api) => {
	"use strict";

	const MAX_SIZE = 20 * 1024 * 1024;

	/**
	 * Uploads one document of a record. The server checks what the file really is.
	 * With `title`, `intro` and `action` it is part of another step, and the only type is not asked for.
	 */
	return (controller, { path, types, type, title, intro, action, onDone }) => {
		const text = (key) => controller.getText(key);
		let file = null;
		const kind = new Select({
			width: "100%", selectedKey: type,
			items: types.map(({ key, text: name }) => new Item({ key, text: name }))
		});
		const mark = (message) => uploader.setValueState(message ? "Error" : "None").setValueStateText(message || "");
		const uploader = new FileUploader({
			width: "100%", fileType: ["pdf", "jpg", "jpeg", "png"], buttonText: "", icon: "sap-icon://open-folder", tooltip: text("chooseDocument"), placeholder: text("chooseDocument"),
			change: (event) => {
				[file] = event.getParameter("files") || [];
				mark(file?.size > MAX_SIZE ? text("documentTooBig") : "");
			},
			typeMissmatch: () => { file = null; mark(text("documentFormats")); }
		});
		const save = async () => {
			if (!file) { mark(text("requiredField")); return; }
			if (file.size > MAX_SIZE) return;
			dialog.setBusy(true);
			try {
				const query = new URLSearchParams({ type: kind.getSelectedKey(), name: file.name });
				const saved = await api.upload(`${path}?${query}`, file, { fileType: "application/octet-stream" });
				dialog.close();
				onDone(saved);
			} catch (error) {
				if (error.status === 400 || error.status === 413) mark(error.message);
				else controller.showError(error);
			} finally {
				if (!dialog.isDestroyed()) dialog.setBusy(false);
			}
		};
		const dialog = new Dialog({
			title: title ?? text("addDocument"), contentWidth: "30rem", busyIndicatorDelay: 200, initialFocus: uploader,
			content: new VBox({
				items: [
					...(intro ? [new Text({ text: intro }).addStyleClass("sapUiSmallMarginBottom")] : []), new Text({ text: text("documentFormats") }),
					new Label({ text: text("colDocumentType"), labelFor: kind, visible: !intro }).addStyleClass("sapUiSmallMarginTop"), kind.setVisible(!intro),
					new Label({ text: text("chooseDocument"), labelFor: uploader, required: true }).addStyleClass("sapUiSmallMarginTop"), uploader
				]
			}).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: action ?? text("add"), type: "Emphasized", press: save }),
			endButton: new Button({ text: text("cancel"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});
