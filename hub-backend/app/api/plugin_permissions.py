"""Administration and live employee checks for use/edit plugin access."""
from __future__ import annotations

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import automation_models as am
from ..db import get_session
from ..deps import current_client, require_perm
from ..services import (
    audit,
    file_io,
    plugin_access,
    plugin_audience,
    plugin_installations,
    plugin_marketplace,
    plugin_packages,
    rbac,
)

admin_router = APIRouter(prefix="/api/v1/admin/plugins", tags=["plugins"])
router = APIRouter(prefix="/api/v1/plugins", tags=["plugins"])


async def _managed(session, user, plugin_id):
    from .plugins import _plugin
    plugin = await _plugin(session, user, plugin_id)
    if plugin.org_id is None and not user.is_super:
        raise HTTPException(403, "系统级插件只能由超级管理员配置权限")
    return plugin


@admin_router.get("/{plugin_id}/access-policy")
async def access_policy(plugin_id: str, user=Depends(require_perm("plugin.manage")),
                        session: AsyncSession = Depends(get_session)):
    await _managed(session, user, plugin_id)
    return await plugin_access.get(session, plugin_id)


@admin_router.patch("/{plugin_id}/access-policy")
async def update_access_policy(plugin_id: str, body: dict = Body(default_factory=dict),
                               user=Depends(require_perm("plugin.manage")),
                               session: AsyncSession = Depends(get_session)):
    plugin = await _managed(session, user, plugin_id)
    before = await plugin_access.get(session, plugin_id)
    try:
        result = await plugin_access.save(session, plugin, body, user.id)
    except plugin_access.PolicyConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    await audit.log(session, user, "plugin.access_policy", "plugin", plugin.id,
                    plugin.name, {"before": before, "after": result})
    await plugin_access.notify(session, plugin, result["updatedAt"])
    return result


@admin_router.get("/{plugin_id}/access-candidates")
async def access_candidates(plugin_id: str, version_id: str = Query("", alias="versionId", max_length=64),
                            user=Depends(require_perm("plugin.manage")),
                            session: AsyncSession = Depends(get_session)):
    plugin = await _managed(session, user, plugin_id)
    result = await plugin_access.preview_candidates(session, plugin, version_id)
    if result is None:
        raise HTTPException(404, "插件版本不存在")
    return result


async def _employee(session, client, plugin_id):
    from .plugin_client_catalog import _client_actor
    actor = await _client_actor(session, client)
    plugin = await session.get(am.Plugin, plugin_id)
    company_scope = await rbac.company_org_ids_for_org(session, actor.org_id)
    if plugin is None or (plugin.org_id is not None
                          and plugin.org_id not in company_scope):
        raise HTTPException(404, "插件不存在或不属于当前组织")
    versions = (await session.execute(select(am.PluginVersion).where(
        am.PluginVersion.plugin_id == plugin.id).order_by(
        am.PluginVersion.created_at.desc(), am.PluginVersion.id.desc()))).scalars().all()
    allowed = await plugin_audience.allowed_version_ids(
        session, [v.id for v in versions], actor.user_id, plugins=[plugin])
    return actor, plugin, versions, allowed


@router.get("/{plugin_id}/permissions")
async def employee_permissions(plugin_id: str,
                               include_installation: bool = Query(False, alias="includeInstallation"),
                               client=Depends(current_client),
                               session: AsyncSession = Depends(get_session)):
    actor, plugin, versions, allowed = await _employee(session, client, plugin_id)
    can_edit = allowed.decisions[plugin.id]["canEdit"]
    usable_ids = {v.id for v in versions if plugin.enabled and v.enabled and v.trust_state == "approved"
                  and plugin_audience.visible(v, allowed)}
    permissions = plugin_access.employee_permissions(
        versions, actor.user_id, can_use=bool(usable_ids), can_edit=can_edit)
    if include_installation:
        # A visible update cannot authorize a preview of a revoked, pinned release.
        rows = await plugin_installations.by_plugin(session, actor.user_id, [plugin_id])
        installation = rows.get(plugin_id)
        policies = await plugin_marketplace.by_plugin(session, [plugin_id])
        policy = plugin_marketplace.public_policy(policies.get(plugin_id))
        installed = bool(installation and installation.enabled
                         and policy["installation"] != plugin_marketplace.NOT_AVAILABLE)
        permissions.update(installed=installed, installedVersionAvailable=bool(
            installed and installation and installation.version_id in usable_ids))
    return {"pluginId": plugin_id, **permissions}


async def _editable_version(session, client, plugin_id):
    actor, plugin, versions, allowed = await _employee(session, client, plugin_id)
    if not allowed.decisions[plugin.id]["canEdit"]:
        raise HTTPException(403, "你没有这个插件的编辑改进权限，或权限已被管理员收回")
    version = plugin_access.editable_version(versions, actor.user_id)
    if version is None:
        raise HTTPException(409, "插件没有可供编辑的版本")
    return plugin, version


@router.api_route("/{plugin_id}/versions/{version_id}/edit-media/{name:path}", methods=["GET", "HEAD"])
async def editable_media(plugin_id: str, version_id: str, name: str, client=Depends(current_client),
                         session: AsyncSession = Depends(get_session)):
    from .plugin_media import version_file
    _, version = await _editable_version(session, client, plugin_id)
    return await version_file(version, version_id, name)


@router.get("/{plugin_id}/draft")
async def editable_plugin(plugin_id: str, client=Depends(current_client),
                          session: AsyncSession = Depends(get_session)):
    plugin, version = await _editable_version(session, client, plugin_id)
    try:
        parsed = await file_io.run(plugin_packages.parse_file, version.package_path)
        if parsed["checksum"] != version.checksum:
            raise ValueError("插件包校验失败")
        draft = plugin_packages.personal_draft(parsed)
    except (OSError, ValueError) as exc:
        raise HTTPException(409, "插件原始包缺失或校验失败，请联系管理员重新发布") from exc
    draft["sourcePluginId"] = plugin.id
    return {"pluginId": plugin.id, "versionId": version.id, "draft": draft}
