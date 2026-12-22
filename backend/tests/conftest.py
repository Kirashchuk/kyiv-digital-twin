"""Офлайн-режим вмикається до першого імпорту app.config, у якому б файлі той не стався."""
import os

os.environ.setdefault("KDT_FORCE_STUB", "1")
