"""Recover missing recommendation snapshots outside the catalog request path."""
import logging

from sqlalchemy import or_, select

from .. import automation_models as am
from . import (
    plugin_access,
    plugin_cover_images,
    plugin_lifecycle_notifications,
    plugin_marketplace,
)

log = logging.getLogger("uvicorn.error")


def _candidates():
    policy, plugin, version = am.PluginCatalogPolicy, am.Plugin, am.PluginVersion
    # Manifest links are passive. Only import a link selected by an administrator.
    return select(policy.plugin_id, policy.cover_url, policy.updated_at, plugin.org_id).join(
        plugin, plugin.id == policy.plugin_id
    ).where(
        policy.featured.is_(True), policy.installation != plugin_marketplace.NOT_AVAILABLE,
        policy.cover_url != "", or_(policy.cover_image.is_(None), policy.cover_image == ""),
        plugin.enabled.is_(True),
        select(version.id).where(version.plugin_id == plugin.id, version.enabled.is_(True),
                                 version.trust_state == "approved").exists(),
    )


async def _restore(sessions, candidate):
    # No database connection or lifecycle lock is held during network I/O.
    image = await plugin_cover_images.snapshot_stored_link(candidate.cover_url)
    async with sessions() as session:
        plugin = await session.get(am.Plugin, candidate.plugin_id)
        if plugin is None:
            return None
        await plugin_lifecycle_notifications.lock_plugin(session, plugin)
        current = await session.execute(_candidates().where(
            am.PluginCatalogPolicy.plugin_id == candidate.plugin_id))
        if current.one_or_none() != candidate:
            return None
        policy = await session.get(am.PluginCatalogPolicy, candidate.plugin_id)
        # Store exactly the bytes validated above. Never refetch a mutable URL at commit.
        policy.cover_image = image
        await session.commit()
        return plugin


async def run(sessions=None):
    """Recover missing snapshots on startup. Failed rows remain eligible on restart."""
    if sessions is None:
        from ..db import SessionLocal
        sessions = SessionLocal
    restored = 0
    changed = {}
    cursor = None
    key = am.PluginCatalogPolicy.plugin_id
    while True:
        # A previous download can outlast another recommendation's publication.
        query = _candidates().order_by(key).limit(1)
        if cursor is not None:
            query = query.where(key > cursor)
        async with sessions() as session:
            row = (await session.execute(query)).one_or_none()
        if row is None:
            break
        try:
            plugin = await _restore(sessions, row)
            if plugin is not None:
                restored += 1
                # A catalog refresh covers the whole audience, regardless of plugin.
                changed[row.org_id] = plugin
        except Exception as error:
            # Download errors may contain private query parameters.
            log.warning("Recommendation snapshot deferred (%s)", type(error).__name__)
        cursor = row.plugin_id
    for plugin in changed.values():
        async with sessions() as session:
            await plugin_access.notify(session, plugin, None, catalog=True)
    return restored
