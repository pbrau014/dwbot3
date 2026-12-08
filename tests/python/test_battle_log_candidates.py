import importlib.util
from pathlib import Path
import unittest

module_path = Path(__file__).resolve().parents[2] / 'src/replay/python/battle_log_candidates.py'
spec = importlib.util.spec_from_file_location('battle_log_candidates', module_path)
candidates = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidates)


def message(arena_id, damage=0, tail=''):
    return (
        "INFO: [Script] [SysMessagesFactory] Got message: "
        "{u'data': {u'arenaUniqueID': " + str(arena_id) + "L, "
        "u'battleCreateTime': 1700000000L, u'damage': " + str(damage) + "L, "
        "u'economicCurrency': ({u'type': 1L, u'subtype': 2L, u'amount': 75000L},), "
        "u'expPenalty': 0L}, u'typeId': 7L}, builder: BattleResults"
    ) + tail


class BattleLogCandidateTests(unittest.TestCase):
    def test_extracts_only_exact_arena_match_as_unmapped_source_candidates(self):
        raw = (message(40, 9) + '\n' + message(41, 12345)).encode('utf-8')
        result = candidates.parse_python_log_candidates(raw, expected_arena_id='41')

        self.assertEqual(result['status'], 'matched')
        self.assertEqual(result['source']['byteLength'], len(raw))
        self.assertEqual(len(result['matches']), 1)
        match = result['matches'][0]
        self.assertEqual(match['lineNumber'], 2)
        self.assertEqual(match['arenaUniqueId'], '41')
        self.assertEqual(match['sourcePath'], 'python.log')
        self.assertEqual(match['candidates']['data.damage'], {
            'status': 'unmapped',
            'rawValue': 12345,
        })
        self.assertEqual(match['candidates']['data.economicCurrency']['rawValue'], [
            {'type': 1, 'subtype': 2, 'amount': 75000},
        ])
        self.assertNotIn('scoreField', match['candidates']['data.damage'])
        self.assertNotIn('normalizedValue', match['candidates']['data.damage'])

    def test_unmatched_arena_returns_no_candidates(self):
        result = candidates.parse_python_log_candidates(
            message(40, 9).encode('utf-8'), expected_arena_id='41'
        )
        self.assertEqual(result['status'], 'unmatched')
        self.assertEqual(result['matches'], [])

    def test_duplicate_arena_messages_are_ambiguous_and_both_are_retained(self):
        raw = (message(41, 10) + '\n' + message(41, 20)).encode('utf-8')
        result = candidates.parse_python_log_candidates(raw, expected_arena_id='41')
        self.assertEqual(result['status'], 'ambiguous')
        self.assertEqual([item['lineNumber'] for item in result['matches']], [1, 2])
        self.assertEqual(
            [item['candidates']['data.damage']['rawValue'] for item in result['matches']],
            [10, 20],
        )

    def test_confirmed_zero_is_distinct_from_absent_candidate(self):
        raw = message(41, 0).encode('utf-8')
        result = candidates.parse_python_log_candidates(raw, expected_arena_id='41')
        row = result['matches'][0]['candidates']
        self.assertEqual(row['data.damage']['rawValue'], 0)
        self.assertEqual(row['data.expPenalty']['rawValue'], 0)
        self.assertNotIn('data.creditsCompensation', row)

    def test_malformed_messages_are_counted_without_echoing_log_text(self):
        raw = (
            "INFO: [Script] [SysMessagesFactory] Got message: {broken private text}, builder: X\n"
            + message(41, 2)
        ).encode('utf-8')
        result = candidates.parse_python_log_candidates(raw, expected_arena_id='41')
        self.assertEqual(result['status'], 'matched')
        self.assertEqual(result['warnings'], [{'code': 'message_parse_failed', 'lineNumber': 1}])
        self.assertNotIn('broken private text', repr(result))

    def test_valid_non_battle_messages_without_arena_are_ignored_without_warnings(self):
        raw = (
            "INFO: [Script] [SysMessagesFactory] Got message: {u'data': {u'other': 1}, u'typeId': 17}, builder: Other\n"
            "INFO: [Script] [SysMessagesFactory] Got message: {u'typeId': 18}, builder: Other"
        ).encode('utf-8')
        result = candidates.parse_python_log_candidates(raw, expected_arena_id='41')
        self.assertEqual(result['status'], 'unmatched')
        self.assertEqual(result['matches'], [])
        self.assertEqual(result['warnings'], [])

    def test_warning_count_is_bounded(self):
        original_limit = getattr(candidates, 'MAX_WARNINGS', None)
        candidates.MAX_WARNINGS = 1
        try:
            raw = (
                "INFO: [Script] [SysMessagesFactory] Got message: {broken one}, builder: X\n"
                "INFO: [Script] [SysMessagesFactory] Got message: {broken two}, builder: X"
            ).encode('utf-8')
            with self.assertRaisesRegex(ValueError, 'warning limit'):
                candidates.parse_python_log_candidates(raw, expected_arena_id='41')
        finally:
            if original_limit is None:
                del candidates.MAX_WARNINGS
            else:
                candidates.MAX_WARNINGS = original_limit

    def test_size_and_line_limits_reject_oversized_inputs(self):
        with self.assertRaisesRegex(ValueError, 'size limit'):
            candidates.parse_python_log_candidates(
                b'x' * 20, expected_arena_id='41', max_bytes=10
            )
        with self.assertRaisesRegex(ValueError, 'line limit'):
            candidates.parse_python_log_candidates(
                b'x' * 40, expected_arena_id='41', max_bytes=100, max_line_bytes=20
            )

    def test_invalid_expected_id_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'arena ID'):
            candidates.parse_python_log_candidates(
                message(41, 2).encode('utf-8'), expected_arena_id='../41'
            )

    def test_result_contains_no_semantic_mapping_or_score_fields(self):
        result = candidates.parse_python_log_candidates(
            message(41, 5).encode('utf-8'), expected_arena_id='41'
        )
        self.assertEqual(result['parser']['name'], 'dwbot-python-log-structural')
        self.assertEqual(result['parser']['version'], '1')
        self.assertEqual(result['schemaVersion'], 1)
        self.assertFalse(any(
            key in {'credits', 'freeXp', 'xp', 'damage'}
            for item in result['matches']
            for key in item.get('candidates', {})
        ))


if __name__ == '__main__':
    unittest.main()
