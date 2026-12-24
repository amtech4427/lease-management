sap.ui.define([
	"sap/m/Button",
	"sap/m/Column",
	"sap/m/ColumnListItem",
	"sap/m/Dialog",
	"sap/m/Label",
	"sap/m/Link",
	"sap/m/MessageStrip",
	"sap/m/MessageToast",
	"sap/m/Table",
	"sap/m/Text",
	"sap/m/VBox",
	"sap/ui/model/json/JSONModel",
	"sap/ui/unified/FileUploader",
	"lease/ui/base/api",
	"lease/ui/model/assign"
], (Button, Column, ColumnListItem, Dialog, Label, Link, MessageStrip, MessageToast, Table, Text, VBox, JSONModel, FileUploader, api, assign) => {
	"use strict";

	const MAX_SIZE = 2 * 1024 * 1024;

	/** Uploads an Excel file in two steps: check it and show the outcome, then save after the user agrees. */
	return (controller, name, onSaved) => {
		const text = (key, args) => controller.getText(key, args);
		const empty = { message: "", messageType: "Information", errors: [], canSave: false, saveText: text("applyUpload", [0]) };
		const model = new JSONModel({ ...empty, busy: false });
		let file = null;

		const send = async (check) => {
			assign(model, { ...empty, busy: true });
			const chosen = file;
			try {
				const result = await api.upload(`api/files/${name}?check=${check}`, chosen);
				if (chosen !== file) return;
				if (result.saved) {
					dialog.close();
					MessageToast.show(text("uploadDone", [result.created, result.changed]));
					onSaved();
				} else show(result);
			} catch (error) {
				assign(model, { message: error.message, messageType: "Error" });
				if (error.status === 401) dialog.close();
			} finally {
				if (chosen === file) model.setProperty("/busy", false);
			}
		};

		const show = ({ rows, created, changed, unchanged, errorCount, errors, warnings }) => {
			const count = created + changed;
			const message = errorCount
				? [text("checkErrors", [errorCount]), errors.length < errorCount ? text("checkMoreErrors", [errors.length, errorCount]) : ""].filter(Boolean).join(" ")
				: count ? text("checkResult", [rows, created, changed, unchanged]) : text("checkNothing");
			assign(model, {
				message: [message, !errorCount && warnings.length ? text("checkWarnings", [warnings.length]) : ""].filter(Boolean).join(" "),
				messageType: errorCount ? "Error" : warnings.length ? "Warning" : count ? "Success" : "Information",
				errors: errorCount ? errors : warnings, canSave: !errorCount && count > 0, saveText: text("applyUpload", [count])
			});
		};

		const uploader = new FileUploader({
			width: "100%", fileType: ["xlsx"], buttonText: "", icon: "sap-icon://open-folder", tooltip: text("chooseFile"), placeholder: text("chooseFile"),
			change: (event) => {
				[file] = event.getParameter("files") || [];
				if (!file) { assign(model, empty); return; }
				if (file.size > MAX_SIZE) { assign(model, { ...empty, message: text("fileTooBig"), messageType: "Error" }); return; }
				send(true);
			}
		});

		const dialog = new Dialog({
			title: text("uploadTitle", [text(`res_${name}`)]),
			contentWidth: "44rem",
			busy: "{upload>/busy}",
			busyIndicatorDelay: 200,
			content: new VBox({
				items: [
					new Text({ text: text("uploadText") }),
					new Link({
						text: text("downloadTemplate"),
						press: () => api.download(`api/files/${name}?template=true`, `${name}-template.xlsx`).catch((error) => controller.showError(error))
					}).addStyleClass("sapUiSmallMarginTopBottom"),
					new Label({ text: text("chooseFile"), labelFor: uploader }),
					uploader,
					new MessageStrip({ text: "{upload>/message}", type: "{upload>/messageType}", showIcon: true, visible: "{= !!${upload>/message} }" })
						.addStyleClass("sapUiSmallMarginTop"),
					new Table({
						visible: "{= ${upload>/errors}.length > 0 }", fixedLayout: false, popinLayout: "GridSmall",
						columns: ["colRow", "colColumn", "colProblem"].map((key) => new Column({ header: new Text({ text: text(key) }) })),
						items: {
							path: "upload>/errors", templateShareable: false,
							template: new ColumnListItem({ cells: [new Text({ text: "{upload>row}" }), new Text({ text: "{upload>column}" }), new Text({ text: "{upload>message}" })] })
						}
					}).addStyleClass("sapUiSmallMarginTop")
				]
			}).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: "{upload>/saveText}", type: "Emphasized", enabled: "{upload>/canSave}", press: () => send(false) }),
			endButton: new Button({ text: text("cancel"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		dialog.setInitialFocus(uploader);
		model.setSizeLimit(500);
		dialog.setModel(model, "upload");
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});
