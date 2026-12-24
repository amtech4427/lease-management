sap.ui.define(["sap/m/Button", "sap/m/Dialog", "sap/m/Input", "sap/m/MessageToast", "sap/m/Text", "sap/m/VBox"], (Button, Dialog, Input, MessageToast, Text, VBox) => {
	"use strict";

	/** Shows the token of a program, this one time. */
	return (controller, name, token) => {
		const input = new Input({ value: token, editable: false, width: "100%" });
		const copy = async () => {
			try {
				await navigator.clipboard.writeText(token);
				MessageToast.show(controller.getText("copied"));
			} catch {
				// Without access to the clipboard, people copy the selected text themselves.
				input.getFocusDomRef().select();
			}
		};
		const dialog = new Dialog({
			title: controller.getText("tokenTitle", [name]), contentWidth: "36rem",
			content: new VBox({ items: [new Text({ text: controller.getText("tokenText", [new URL("api/v1/openapi.json", document.baseURI).href]) }), input.addStyleClass("sapUiSmallMarginTop")] }).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: controller.getText("copy"), icon: "sap-icon://copy", type: "Emphasized", press: copy }),
			endButton: new Button({ text: controller.getText("close"), press: () => dialog.close() }),
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});
