import frappe


def invalidate_assets_cache():
    """Publish the final island asset manifest to Desk workers."""
    frappe.client_cache.delete_value("assets_json", shared=True)
