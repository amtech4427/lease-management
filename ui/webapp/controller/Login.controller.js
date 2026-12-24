sap.ui.define(["lease/ui/base/BaseController", "lease/ui/base/api"], (BaseController, api) => {
	"use strict";

	const REMEMBERED = "lease.client";

	return BaseController.extend("lease.ui.controller.Login", {
		onInit() {
			// A shared installation asks for the client. A link such as /?client=acme fills it in, and the browser remembers it.
			this.byId("client").setValue(new URLSearchParams(window.location.search).get("client") ?? this.remembered());
			// Lets the browser's password manager recognise the fields.
			for (const [id, value] of [["email", "username"], ["password", "current-password"]]) {
				this.byId(id).addEventDelegate({
					onAfterRendering: () => this.byId(id).getFocusDomRef()?.setAttribute("autocomplete", value)
				});
			}
		},

		/** Without access to its storage, a browser just remembers nothing. */
		remembered(code) {
			try {
				if (code === undefined) return window.localStorage.getItem(REMEMBERED) ?? "";
				if (code) window.localStorage.setItem(REMEMBERED, code);
				else window.localStorage.removeItem(REMEMBERED);
			} catch { /* see above */ }
			return "";
		},

		showMessage(text) {
			this.byId("message").setText(text).setVisible(Boolean(text));
		},

		async onSignIn() {
			const asksClient = this.getSession().getProperty("/brand/asksClient") === true;
			const client = this.byId("client").getValue().trim().toLowerCase();
			const email = this.byId("email").getValue().trim();
			const password = this.byId("password").getValue();
			if (!email || !password) {
				this.showMessage(this.getText("loginMissing"));
				return;
			}
			const button = this.byId("signIn");
			button.setBusy(true);
			this.showMessage("");
			try {
				await api.post("api/login", asksClient ? { client, email, password } : { email, password });
				this.byId("password").setValue("");
				// Whoever signs in starts at Home, not on the page that was open before.
				window.history.replaceState(null, "", window.location.pathname + (asksClient ? "" : window.location.search));
				if (asksClient) {
					this.remembered(client);
					// The name and colors of the client come with the page.
					window.location.reload();
					return;
				}
				this.getOwnerComponent().getEventBus().publish("session", "signedIn");
			} catch (error) {
				this.showMessage(error.message);
			} finally {
				button.setBusy(false);
			}
		}
	});
});
