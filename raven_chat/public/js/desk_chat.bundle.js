$(document).on("app_ready", async () => {
	const user = frappe.session.user;
	const name = "raven_chat.drawer";
	if (
		!user ||
		user === "Guest" ||
		!frappe.boot.ui_islands?.includes(name) ||
		document.querySelector("#raven-desk-chat")
	)
		return;

	try {
		const response = await fetch("/api/method/raven.api.raven_users.get_current_raven_user");
		if (!response.ok) return;
		const { message: profile } = await response.json();
		if (Number(profile?.enabled) !== 1 || document.querySelector("#raven-desk-chat")) return;
	} catch {
		return;
	}

	const host = document.createElement("div");
	host.id = "raven-desk-chat";
	document.body.append(host);
	frappe.ui.mount_island(name, host).ready.catch(() => host.remove());
});
