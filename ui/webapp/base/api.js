sap.ui.define([], () => {
	"use strict";

	let csrfToken = "";
	let clientCode = "";
	let onSignedOut = () => {};
	let onClientChanged = () => {};

	/** An error the server explained, with messages per input field in `fields`. */
	class ApiError extends Error {
		constructor(status, body) {
			super(body.message);
			this.status = status;
			this.code = body.code;
			this.fields = body.fields || {};
			this.findings = body.findings;
		}
	}

	const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

	async function send(method, path, body, { allowSignedOut = false, asFile = false, fileType = XLSX, csrfToken: ownToken } = {}) {
		const headers = {};
		const isFile = body instanceof Blob;
		if (body !== undefined) headers["Content-Type"] = isFile ? fileType : "application/json";
		if (method !== "GET") headers["X-CSRF-Token"] = ownToken ?? csrfToken;

		// So that a page never shows data of another client, opened in another tab.
		if (clientCode) headers["X-Client"] = clientCode;

		let response;
		try {
			response = await fetch(path, { method, headers, body: body === undefined || isFile ? body : JSON.stringify(body) });
		} catch {
			throw new ApiError(0, { code: "offline", message: "The server cannot be reached. Check your connection and try again." });
		}
		if (response.ok && asFile) return response.blob();
		const data = await response.json().catch(() => ({ message: "The server sent an unexpected answer. Try again in a moment." }));
		if (response.ok) return data;
		if (response.status === 401 && allowSignedOut) return null;
		if (response.status === 401 && data.code === "signed_out") onSignedOut();
		if (data.code === "client_changed") onClientChanged();
		throw new ApiError(response.status, data);
	}

	return {
		get: (path, options) => send("GET", path, undefined, options),
		post: (path, body = {}, options) => send("POST", path, body, options),
		put: (path, body) => send("PUT", path, body),
		patch: (path, body, options) => send("PATCH", path, body, options),
		remove: (path) => send("DELETE", path),
		upload: (path, file, options) => send("POST", path, file, options),
		/** Saves a file from the server under the given name. With a `body` the request is sent as POST. */
		async download(path, fileName, body) {
			const link = document.createElement("a");
			link.href = URL.createObjectURL(await send(body ? "POST" : "GET", path, body, { asFile: true }));
			link.download = fileName;
			link.click();
			setTimeout(() => URL.revokeObjectURL(link.href), 10000);
		},
		setCsrfToken(token) { csrfToken = token; },
		/** The client this page shows, in a shared installation. */
		setClient(code) { clientCode = code || ""; },
		onClientChanged(handler) { onClientChanged = handler; },
		/** Opens a page for printing in a tab of its own. */
		openPage(path) { window.open(clientCode ? `${path}${path.includes("?") ? "&" : "?"}client=${clientCode}` : path, "_blank", "noopener"); },
		onSignedOut(handler) { onSignedOut = handler; }
	};
});
