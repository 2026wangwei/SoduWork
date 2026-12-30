"""Operator-only mapping between a managed login and an approved connector read.

The ciphertext is purpose-bound and tied to the exact deployment entry. Read
approval cannot be supplied through a desktop request or a connector package.
"""
from __future__ import annotations

import os
import sys
import time
from typing import Literal

from cryptography.fernet import InvalidToken
from pydantic import Field

from . import connector_oauth_registry as registry
from . import connector_read_graph as graph
from . import managed_bindings as policies
from . import mcp_read_schema as schema


def enabled():
    return (os.environ.get("SODUWORK_CONNECTOR_READS") == "1"
            and os.environ.get("SODUWORK_CONNECTOR_MCP") == "1")


class Related(policies.Policy):
    fields: list[str] = Field(min_length=1, max_length=32)
    outputDigest: str = Field(default="", pattern="^([a-f0-9]{64})?$")


class Subject(policies.Policy):
    owner: str = Field(min_length=1, max_length=128)
    account: str = Field(min_length=1, max_length=512, repr=False)
    resources: list[int] = Field(min_length=1, max_length=100, repr=False)
    relatedResources: dict[str, list[int]] = Field(default_factory=dict, max_length=graph.MAX_CALLS - 1, repr=False)


class Mapping(policies.Policy):
    provider: str
    slot: str = Field(pattern="^[a-z][a-z0-9_-]{0,47}$")
    reviewer: str = Field(min_length=1, max_length=128)
    expiresAt: int = Field(gt=0, le=2**53 - 1)
    definition: str = Field(pattern="^[a-f0-9]{64}$")
    declaration: dict = Field(repr=False)
    wire: Literal["auto", "modern"]
    outputDigest: str = Field(default="", pattern="^([a-f0-9]{64})?$")
    allowLegacyText: bool = False
    stableSubject: bool
    fields: list[str] = Field(min_length=1, max_length=64)
    related: dict[str, Related] = Field(default_factory=dict, max_length=graph.MAX_CALLS - 1)
    subjects: list[Subject] = Field(min_length=1, max_length=500, repr=False)

    def scopes(self, root, subject):
        return (graph.Scope(root, frozenset(self.fields), frozenset(subject.resources), self.outputDigest),
                *(graph.Scope(name, frozenset(item.fields), frozenset(subject.relatedResources[name]), item.outputDigest)
                  for name, item in self.related.items()))

    def check(self, binding):
        tool = binding.tools[0]
        if (binding.provider != self.provider or binding.transport != "mcpHttp"
                or binding.flow != policies.USER or not binding.organizationHeader or not self.stableSubject
                or (self.allowLegacyText and (self.wire != "auto" or self.outputDigest or self.related))
                or self.related.keys() != set(binding.names[1:])
                or any(len(set(child.fields)) != len(child.fields) for child in self.related.values())
                or not (binding.identitySource == "oidc" or binding.identityUrl)
                or not tool.schemaDigest or not tool.readOnly or tool.fixed or tool.parameters
                or not self.reviewer.strip() or self.expiresAt <= time.time() * 1000
                or len(set(self.fields)) != len(self.fields)
                or len({(s.owner, s.account) for s in self.subjects}) != len(self.subjects)
                or any(not s.owner.strip() or not s.account.strip() or "*" in (s.owner, s.account)
                       or s.relatedResources.keys() != self.related.keys()
                       or any(not 1 <= len(keys) <= 100 or len(set(keys)) != len(keys)
                              or any(abs(k) > 2**53 - 1 for k in keys)
                              for keys in (s.resources, *s.relatedResources.values()))
                       for s in self.subjects)):
            raise ValueError()
        selected = graph.validate(self.declaration, self.definition, self.scopes(tool.name, self.subjects[0]))
        for item in binding.tools:
            inputs = selected[item.name]["inputs"]
            if (not item.schemaDigest or not item.readOnly or item.fixed or item.scope != "resource"
                    or item.parameters != {name: field["type"] for name, field in inputs.items()}
                    or set(item.required) != {name for name, field in inputs.items() if field["required"]}):
                raise ValueError()


def _target(data, binding):
    authority = data.authorizationServers[binding.issuerRef]
    entry = binding.snapshot(exclude={"readMapping"})
    if binding.clientRegistration == "metadata":
        entry["clientId"] = data.client_metadata(binding)["client_id"]
    return schema.digest([entry, authority.model_dump()])


def seal(data, body):
    """Seal only an independently reviewed declaration for an existing policy."""
    review = Mapping.model_validate(body)
    binding, = [item for item in data.bindings if item.provider == review.provider]
    if len(binding.tools) > 1:
        if data.schemaVersion != 2:
            raise ValueError()
        binding.check(for_sealing=True)
    else:
        binding.check()
    review.check(binding)
    raw = schema.encoded(["connector-read-v1", _target(data, binding), review.model_dump()])
    sealed = registry.cipher().encrypt(raw).decode()
    if len(sealed) > 800_000:
        raise ValueError()
    return sealed


def unseal(data, binding):
    try:
        raw = registry.cipher().decrypt(binding.readMapping.encode())
        purpose, target, body = schema.decode(raw)
        if data.schemaVersion != 2 or purpose != "connector-read-v1" or target != _target(data, binding):
            raise ValueError()
        review = Mapping.model_validate(body)
        review.check(binding)
        return review
    except (InvalidToken, TypeError, ValueError, KeyError, IndexError, RecursionError, OverflowError):
        raise ValueError("受管连接读取审核已失效") from None


if __name__ == "__main__":
    # Read reviewed input on stdin. Never echo malformed policy data or credentials.
    try:
        raw = sys.stdin.buffer.read(600_001)
        if len(raw) > 600_000:
            raise ValueError()
        print(seal(policies.deployment(), schema.decode(raw)))
    except (OSError, ValueError, TypeError, KeyError, IndexError, RecursionError, OverflowError):
        raise SystemExit("无法生成读取映射，请复核声明、授权主体、资源与部署策略") from None
