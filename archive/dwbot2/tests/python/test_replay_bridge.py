import importlib.util
from pathlib import Path
import unittest

bridge_path = Path(__file__).resolve().parents[2] / 'src/replay/python/replay_parser_bridge.py'
spec = importlib.util.spec_from_file_location('replay_bridge', bridge_path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
from battle_results_schema import decode_battle_results

class ReplayIdentityTests(unittest.TestCase):
    def test_arena_anchor_projection_contains_no_replay_score_or_identity_fields(self):
        result = bridge.arena_id_only_payload(
            {'arenaUniqueID': 123456789, 'own_db_id': 987654, 'own_private': {'credits': 500}},
            '0.1.4',
        )
        self.assertEqual(result, {
            'parser': {'name': 'wows-replay-parser', 'version': '0.1.4'},
            'arenaUniqueId': '123456789',
        })

    def test_arena_anchor_projection_rejects_absent_or_non_numeric_ids(self):
        for battle_results in ({}, {'arenaUniqueID': 'battle-123'}, {'arenaUniqueID': 0}):
            with self.assertRaises(ValueError):
                bridge.arena_id_only_payload(battle_results, '0.1.4')

    def test_reads_account_id_from_native_parser_stats(self):
        result = bridge.battle_results_json({'players': [{'stats': {'account_db_id': 123456}}]})
        self.assertEqual(result['players'][0]['accountDbId'], '123456')

    def test_missing_account_id_does_not_become_list_slot(self):
        result = bridge.battle_results_json({'players': [{'stats': {}}]})
        self.assertIsNone(result['players'][0]['accountDbId'])

    def test_dictionary_key_can_supply_account_id(self):
        result = bridge.battle_results_json({'players': {'123456': {'stats': {}}}})
        self.assertEqual(result['players'][0]['accountDbId'], '123456')

    def test_exact_build_decoder_preserves_negative_training_entities_without_participant_identity(self):
        schema = bridge.exact_schema_for_build('13533378')
        public_names = schema['CLIENT_PUBLIC_RESULTS']
        players = {}
        for entity_id in (-268369920, 123456):
            values = [None] * len(public_names)
            values[public_names.index('account_db_id')] = entity_id
            values[public_names.index('damage')] = 10
            players[str(entity_id)] = values
        private_names = schema['PLAYER_PRIVATE_RESULTS']
        private = [None] * len(private_names)
        for field, schema_key in (('init_economics', 'INIT_ECONOMICS'), ('common_economics', 'COMMON_ECONOMICS'), ('subtotal_economics', 'SUBTOTAL_ECONOMICS')):
            private[private_names.index(field)] = [None] * len(schema[schema_key])
        common = [None] * len(schema['COMMON_RESULTS'])
        result = decode_battle_results({'playersPublicInfo': players, 'privateDataList': private, 'commonList': common, 'accountDBID': 123456}, schema, '13533378')
        bot = next(player for player in result['players'] if player['entityId'] == '-268369920')
        self.assertIsNone(bot['accountDbId'])
        self.assertEqual(bot['stats']['damage'], 10)
        self.assertEqual(len(result['players']), 2)

    def test_exact_build_decoder_rejects_player_key_field_mismatch(self):
        schema = bridge.exact_schema_for_build('13533378')
        public_names = schema['CLIENT_PUBLIC_RESULTS']
        values = [None] * len(public_names)
        values[public_names.index('account_db_id')] = 987654
        private_names = schema['PLAYER_PRIVATE_RESULTS']
        private = [None] * len(private_names)
        for field, schema_key in (('init_economics', 'INIT_ECONOMICS'), ('common_economics', 'COMMON_ECONOMICS'), ('subtotal_economics', 'SUBTOTAL_ECONOMICS')):
            private[private_names.index(field)] = [None] * len(schema[schema_key])
        common = [None] * len(schema['COMMON_RESULTS'])
        with self.assertRaisesRegex(ValueError, 'entity key and player field disagree'):
            decode_battle_results({'playersPublicInfo': {'123456': values}, 'privateDataList': private, 'commonList': common, 'accountDBID': 123456}, schema, '13533378')


class RibbonSlotPresenceTests(unittest.TestCase):
    def test_explicit_zero_positive_and_missing_slots_are_distinct(self):
        raw = [None] * 484
        raw[481] = 0
        raw[483] = 7
        ribbons = bridge.ribbon_counts_from_raw(raw)
        self.assertEqual(ribbons["0"], 0)
        self.assertIsNone(ribbons["1"])
        self.assertEqual(ribbons["2"], 7)
        self.assertIsNone(ribbons["59"])

    def test_fallback_bridge_reads_raw_slots_without_calling_zero_default_helper(self):
        raw = [None] * 484
        raw[481] = 0
        raw[483] = 7
        def forbidden_helper():
            raise AssertionError("zero-default convenience method must not be called")
        result = bridge.battle_results_json({
            "common": {}, "players": [{"stats": {}, "extra": {}, "raw": raw, "ribbon_counts": forbidden_helper}],
            "own_db_id": 123456, "own_private": {},
        })
        ribbons = result["players"][0]["ribbonCounts"]
        self.assertEqual(ribbons["0"], 0)
        self.assertIsNone(ribbons["1"])
        self.assertEqual(ribbons["2"], 7)

    def test_absent_or_truncated_ribbon_tail_remains_missing(self):
        ribbons = bridge.ribbon_counts_from_raw([None] * 481)
        self.assertEqual(len(ribbons), 60)
        self.assertTrue(all(value is None for value in ribbons.values()))

    def test_exact_build_decoder_retains_raw_ribbon_slot_states(self):
        schema = bridge.exact_schema_for_build("13533378")
        fields = schema["CLIENT_PUBLIC_RESULTS"]
        raw_player = [None] * len(fields)
        raw_player[fields.index("account_db_id")] = 123456
        raw_player[481] = 0
        raw_player[483] = 2
        private_fields = schema["PLAYER_PRIVATE_RESULTS"]
        private = [None] * len(private_fields)
        for field, schema_key in (("init_economics", "INIT_ECONOMICS"), ("common_economics", "COMMON_ECONOMICS"), ("subtotal_economics", "SUBTOTAL_ECONOMICS")):
            private[private_fields.index(field)] = [None] * len(schema[schema_key])
        common = [None] * len(schema["COMMON_RESULTS"])
        decoded = decode_battle_results({"playersPublicInfo": {"123456": raw_player}, "privateDataList": private, "commonList": common, "accountDBID": 123456}, schema, "13533378")
        ribbons = decoded["players"][0]["ribbonCounts"]
        self.assertEqual(ribbons["0"], 0)
        self.assertIsNone(ribbons["1"])
        self.assertEqual(ribbons["2"], 2)

if __name__ == '__main__':
    unittest.main()
