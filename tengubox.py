"""Локальное управление настройками приватности Claude Code."""

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

OPTIONS = {
    "DISABLE_TELEMETRY": "Метрики использования",
    "DISABLE_ERROR_REPORTING": "Отчёты об ошибках",
    "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "Опросы о качестве сессии",
    "DISABLE_FEEDBACK_COMMAND": "Отправка отзывов и отчётов через /feedback",
}


def unique_keys(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError("В JSON повторяется ключ. Изменения не внесены.")
    return result


def read(path):
    if path.is_symlink():
        raise ValueError("Файл является символьной ссылкой. Проверьте путь.")
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return None, {}
    data = json.loads(raw, object_pairs_hook=unique_keys)
    if not isinstance(data, dict) or not isinstance(data.get("env", {}), dict):
        raise TypeError("Ожидался объект JSON с необязательным объектом env.")
    return raw, data


def save(path, data, expected):
    raw = (
        json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    ).encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        staged = Path(tmp.name)
    try:
        staged.write_bytes(raw)
        if read(path)[0] != expected:
            raise ValueError("Файл изменился параллельно. Повторите проверку.")
        os.replace(staged, path)
    finally:
        staged.unlink(missing_ok=True)


class Profile:
    def __init__(self, directory):
        self.settings = directory / "settings.json"
        self.undo = directory / "tengubox-undo.json"

    def status(self):
        env = read(self.settings)[1].get("env", {})
        return {key: env.get(key) == "1" for key in OPTIONS}

    def apply(self):
        raw, data = read(self.settings)
        had_env = "env" in data
        env = data.setdefault("env", {})
        missing = [key for key in OPTIONS if key not in env]
        if any(key in env and env[key] != "1" for key in OPTIONS):
            raise ValueError(
                "У параметра уже есть другое значение. Проверьте env вручную."
            )
        if not missing:
            return
        record = {"added": missing, "had_env": had_env}
        previous, existing = read(self.undo)
        if previous is None:
            save(self.undo, record, None)
        elif record != existing:
            raise ValueError(
                "Сохранён другой набор изменений. Сначала выполните откат."
            )
        env.update(dict.fromkeys(missing, "1"))
        save(self.settings, data, raw)

    def restore(self):
        previous, record = read(self.undo)
        if previous is None:
            return
        added = record.get("added")
        if (
            not isinstance(added, list)
            or not added
            or not all(isinstance(k, str) and k in OPTIONS for k in added)
            or not isinstance(record.get("had_env"), bool)
        ):
            raise ValueError("Повреждён файл отката. Настройки не изменены.")
        raw, data = read(self.settings)
        env = data.get("env", {})
        if any(key in env and env[key] != "1" for key in added):
            raise ValueError("Параметр изменён после применения. Откат остановлен.")
        if any(key in env for key in added):
            for key in added:
                env.pop(key, None)
            if not env and not record["had_env"]:
                del data["env"]
            save(self.settings, data, raw)
        if read(self.undo)[0] == previous:
            self.undo.unlink()


def window(profile):
    import tkinter as tk
    from tkinter import messagebox, ttk

    root = tk.Tk()
    root.title("TenguBox  •  Claude Code")
    root.resizable(False, False)
    box = ttk.Frame(root, padding=24)
    box.grid()
    box.columnconfigure(0, weight=1)

    def line(label, row, **kw):
        ttk.Label(box, text=label, **kw).grid(row=row, columnspan=2, sticky="w", pady=5)

    line("Приватность Claude Code", 0, font=("Segoe UI", 16, "bold"))
    line("Для CLI и локальных сессий Code в Desktop. Все проекты.", 1)
    line("Значения в пользовательском settings.json", 2, font=("Segoe UI", 10, "bold"))
    labels = {}
    for row, (key, title) in enumerate(OPTIONS.items(), 3):
        ttk.Label(box, text=title).grid(row=row, column=0, sticky="w", pady=4)
        labels[key] = ttk.Label(box)
        labels[key].grid(row=row, column=1, sticky="e", padx=(24, 0))
    line(
        "После изменения перезапустите Claude Code. Remote Control может стать\n"
        "недоступен. Статус показывает настройки файла, без проверки трафика.\n"
        "Настройки оболочки Desktop и аккаунта не меняются.",
        7,
    )
    buttons = ttk.Frame(box)
    buttons.grid(row=8, columnspan=2, sticky="ew", pady=(14, 0))

    def refresh(action=None):
        try:
            if action:
                action()
            status = profile.status()
            for key, active in status.items():
                labels[key].configure(
                    text="Отключено" if active else "Требует проверки",
                    foreground="#126349" if active else "#885306",
                )
            apply_button.configure(
                state="disabled" if all(status.values()) else "normal"
            )
            restore_button.configure(
                state="normal" if profile.undo.exists() else "disabled"
            )
        except (TypeError, ValueError, OSError) as exc:
            for label in labels.values():
                label.configure(text="Нет данных")
            messagebox.showerror("TenguBox", str(exc), parent=root)

    apply_button = ttk.Button(
        buttons, text="Применить 4 настройки", command=lambda: refresh(profile.apply)
    )
    apply_button.pack(side="left")
    restore_button = ttk.Button(
        buttons, text="Откатить", command=lambda: refresh(profile.restore)
    )
    restore_button.pack(side="left", padx=8)
    ttk.Button(buttons, text="Проверить", command=refresh).pack(side="right")
    refresh()
    root.mainloop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action",
        choices=["status", "apply", "restore", "gui"],
        default="status",
        nargs="?",
    )
    action = parser.parse_args().action
    profile = Profile(Path(os.getenv("CLAUDE_CONFIG_DIR") or Path.home() / ".claude"))
    if action == "gui":
        window(profile)
        return 0
    if action == "apply":
        profile.apply()
    elif action == "restore":
        profile.restore()
    status = profile.status()
    print(profile.settings)
    for key, active in status.items():
        print(key, "= 1" if active else "!= 1")
    return 0 if action == "restore" or all(status.values()) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (TypeError, ValueError, OSError) as error:
        print(error, file=sys.stderr)
        sys.exit(2)
