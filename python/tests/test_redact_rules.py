"""TST-CLG-020: the shared examples hold for Python, so the three redactors agree."""

from __future__ import annotations

import unittest
from pathlib import Path

from cmon_logging.redact import REDACT_RULES_PATH, count_groups, load_redact_rules, redact_text

PACKAGE_ROOT = Path(__file__).resolve().parents[2]


def read_examples() -> list[tuple[str, str]]:
    lines = (PACKAGE_ROOT / "test" / "redact-examples.tsv").read_text(encoding="utf-8").split("\n")
    pairs = [line.split("\t") for line in lines if line.strip() and not line.startswith("#")]
    return [(input_text, expected) for input_text, expected in pairs]


class RedactRulesTest(unittest.TestCase):
    def test_python_writes_every_shared_example_as_expected(self) -> None:
        examples = read_examples()
        self.assertGreater(len(examples), 10)
        for input_text, expected in examples:
            with self.subTest(input=input_text):
                self.assertEqual(redact_text(input_text), expected)

    def test_the_rule_file_is_shared_and_a_missing_one_is_refused(self) -> None:
        self.assertEqual(REDACT_RULES_PATH, PACKAGE_ROOT.parent / "redactor" / "redact-rules.tsv")
        self.assertGreaterEqual(len(load_redact_rules()), 8)
        with self.assertRaises(FileNotFoundError):
            load_redact_rules(PACKAGE_ROOT / "no-such-rules.tsv")
        self.assertEqual(count_groups(r"\b(a|b)\(c\)(d)"), 2)
        self.assertEqual(count_groups(r"[(a)](b)[]()](c)[^]()](d)"), 3)
        self.assertEqual(count_groups(r"(?:non-cap)(?P<named>x)(?=look)(?!neg)"), 1)

        import tempfile

        with tempfile.TemporaryDirectory() as tmp_alt:
            alt_file = Path(tmp_alt) / "alt.tsv"
            alt_file.write_text("alt-secret\t\tkey=\tfoo|bar\t;\n", encoding="utf-8")
            rule = load_redact_rules(alt_file)[0]
            masked = rule.pattern.sub(
                lambda m: f"{m.group(1)}[REDACTED]{m.group(rule.after_group)}",
                "prefix key=bar; suffix",
            )
            self.assertEqual(masked, "prefix key=[REDACTED]; suffix")

        leaked_pattern = "([unclosed-secret-pattern"
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.tsv"
            bad.write_text(f"spaced-rule i {leaked_pattern} [A-Z]+\n", encoding="utf-8")
            with self.assertRaises(ValueError) as ctx:
                load_redact_rules(bad)
            self.assertIn("has 1 column instead of 5", str(ctx.exception))
            self.assertNotIn(leaked_pattern, str(ctx.exception))

    def test_a_broken_rule_is_named_and_its_text_never_reaches_the_error(self) -> None:
        import tempfile

        leaked_pattern = "[unclosed-secret-class"
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.tsv"
            bad.write_text(f"broken-rule\ti\t\t{leaked_pattern}\t\n", encoding="utf-8")
            with self.assertRaises(ValueError) as ctx:
                load_redact_rules(bad)
            self.assertIn(
                "the rule 'broken-rule' has a pattern that is not a valid regular expression",
                str(ctx.exception),
            )
            self.assertNotIn(leaked_pattern, str(ctx.exception))

            short = Path(tmp) / "short.tsv"
            short.write_text("spaced-rule\ti\tonly-three-columns\n", encoding="utf-8")
            with self.assertRaises(ValueError) as ctx:
                load_redact_rules(short)
            self.assertIn("the rule 'spaced-rule' has 3 columns instead of 5", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
