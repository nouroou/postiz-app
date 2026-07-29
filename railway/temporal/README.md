# Postiz Temporal wrapper

The official Postiz Compose deployment uses `temporalio/auto-setup:1.28.1` and
mounts `dynamicconfig/development-sql.yaml`. Railway image services cannot use
that Compose bind mount, so this wrapper pins the same Temporal image and adds
the same file at `/etc/temporal/config/dynamicconfig/development-sql.yaml`.

The wrapper does not change `ENTRYPOINT` or `CMD`; it starts exactly like the
upstream `temporalio/auto-setup` image. Temporal Admin Tools is intentionally
not included because Postiz does not require it at runtime.

The embedded YAML intentionally matches the current upstream Compose file,
including its development-only search-attribute cache refresh setting. Review
that upstream setting whenever the pinned Temporal/Postiz release is upgraded.
