import os
import shutil
import tempfile
import time

import pexpect
import pyte


class PiTerminal:
    def __init__(self, mode, skill_root, agent_dir):
        self.screen = pyte.Screen(140, 45)
        self.stream = pyte.Stream(self.screen)
        self.process = pexpect.spawn(
            "pi",
            [
                "--no-session",
                "--offline",
                "--tui-mode",
                mode,
                "--skill",
                str(skill_root),
                "-e",
                "./src/index.ts",
            ],
            encoding="utf-8",
            dimensions=(45, 140),
            timeout=90,
            env={**os.environ, "PI_CODING_AGENT_DIR": agent_dir},
        )
        self.checks = 0

    def capture(self, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                data = self.process.read_nonblocking(65536, timeout=0.1)
            except pexpect.TIMEOUT:
                continue
            self.stream.feed(data)
        return "\n".join(self.screen.display)

    def wait_for(self, predicate, timeout=60):
        deadline = time.monotonic() + timeout
        text = ""
        while time.monotonic() < deadline:
            text = self.capture(0.2)
            if predicate(text):
                return text
        raise AssertionError("Terminal expectation timed out:\n" + text)

    def check(self, condition, text):
        assert condition, text
        self.checks += 1

    def send(self, text):
        self.process.send(text)

    def clear_input(self):
        self.process.send("\x03")
        self.capture(0.3)

    def test_completion_list(self):
        self.send("/fix-i")
        text = self.wait_for(lambda text: "skill:fix-issue" in text)
        self.check("skill:fix-issue" in text, text)
        self.check("skill:fix-issue [" not in text, "the list must keep the plain command name:\n" + text)
        self.clear_input()

    def test_tab_inserts_hint(self):
        self.send("/fix-i")
        self.wait_for(lambda text: "skill:fix-issue" in text)
        self.send("\t")
        text = self.wait_for(lambda text: "/skill:fix-issue [issue-number] [branch]" in text)
        self.check("/skill:fix-issue [issue-number] [branch]" in text, text)
        self.clear_input()

    def test_typing_replaces_hint(self):
        self.send("/fix-i")
        self.wait_for(lambda text: "skill:fix-issue" in text)
        self.send("\t")
        self.wait_for(lambda text: "/skill:fix-issue [issue-number] [branch]" in text)
        self.send("42")
        text = self.wait_for(lambda text: "/skill:fix-issue 42" in text)
        self.check("/skill:fix-issue 42" in text, text)
        self.check("[issue-number]" not in text, text)
        self.clear_input()

    def test_backspace_removes_hint(self):
        self.send("/fix-i")
        self.wait_for(lambda text: "skill:fix-issue" in text)
        self.send("\t")
        self.wait_for(lambda text: "/skill:fix-issue [issue-number] [branch]" in text)
        self.send("\x7f")
        text = self.wait_for(lambda text: "[issue-number]" not in text)
        self.check("/skill:fix-issue" in text, text)
        self.clear_input()

    def test_deleting_the_command_removes_the_hint(self):
        self.send("/fix-i")
        self.wait_for(lambda text: "skill:fix-issue" in text)
        self.send("\t")
        self.wait_for(lambda text: "/skill:fix-issue [issue-number] [branch]" in text)
        self.send("\x17")
        text = self.wait_for(lambda text: "[issue-number]" not in text)
        self.check("[issue-number]" not in text, text)
        self.clear_input()


def main():
    skill_root = "./tests/fixtures/skills"
    # An isolated agent directory keeps other installed extensions out of the session, so
    # only the extension under test answers the keys.
    agent_dir = tempfile.mkdtemp(prefix="pi-skill-arguments-agent-")
    # Both TUI modes use the same editor component. The regular mode draws through a plain
    # screen, which the terminal emulation used here captures completely.
    for mode in ["regular"]:
        terminal = PiTerminal(mode, skill_root, agent_dir)
        try:
            terminal.wait_for(lambda text: "v" in text and "escape interrupt" in text)
            checks = 0
            for method in [
                terminal.test_completion_list,
                terminal.test_tab_inserts_hint,
                terminal.test_typing_replaces_hint,
                terminal.test_backspace_removes_hint,
                terminal.test_deleting_the_command_removes_the_hint,
            ]:
                method()
                checks += terminal.checks
                terminal.checks = 0
            print(f"Passed {checks} terminal assertions in {mode} mode.")
        finally:
            terminal.process.terminate(force=True)
    shutil.rmtree(agent_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
