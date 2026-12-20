import { SafetyAlertService } from './safety-alert.service';
import { DrugInteractionService } from './drug-interaction.service';
import { Prescription } from '../entities/prescription.entity';

/**
 * Allergy and duplicate-therapy screening (#1526). The screening methods are
 * pure, so the services are constructed directly with inert dependencies.
 */
describe('Medication safety screening', () => {
  const drugInteractionService = new DrugInteractionService({} as any, {} as any, {} as any);
  const safetyAlertService = new SafetyAlertService({} as any, {} as any, drugInteractionService);

  describe('SafetyAlertService.checkAllergies', () => {
    it('raises a critical alert for a penicillin-allergic patient prescribed amoxicillin', () => {
      const alerts = safetyAlertService.checkAllergies(
        ['Penicillin'],
        [{ name: 'Amoxicillin 500 mg capsule' }],
      );

      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({
        type: 'ALLERGY',
        severity: 'critical',
        matchType: 'class',
        allergen: 'Penicillin',
        medication: 'Amoxicillin 500 mg capsule',
        drugClass: 'penicillins',
      });
    });

    it('recognises common allergy shorthand (PCN, sulfa)', () => {
      expect(safetyAlertService.checkAllergies(['PCN'], [{ name: 'Piperacillin' }])).toHaveLength(
        1,
      );
      expect(
        safetyAlertService.checkAllergies(['sulfa'], [{ name: 'Sulfamethoxazole/Trimethoprim' }]),
      ).toHaveLength(1);
    });

    it('treats an allergy to one drug as an allergy to its class', () => {
      const alerts = safetyAlertService.checkAllergies(['amoxicillin'], [{ name: 'Ampicillin' }]);
      expect(alerts[0]).toMatchObject({ severity: 'critical', matchType: 'class' });
    });

    it('raises a critical direct match when the medication is the allergen', () => {
      const alerts = safetyAlertService.checkAllergies(
        ['ibuprofen'],
        [{ name: 'Ibuprofen 400mg' }],
      );
      expect(alerts[0]).toMatchObject({ severity: 'critical', matchType: 'direct' });
    });

    it('raises a moderate cross-sensitivity alert for penicillin allergy and a cephalosporin', () => {
      const alerts = safetyAlertService.checkAllergies(['penicillin'], [{ name: 'Cephalexin' }]);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({
        severity: 'moderate',
        matchType: 'cross-sensitivity',
        drugClass: 'cephalosporins',
      });
    });

    it('honours a therapeutic class declared on the medication', () => {
      const alerts = safetyAlertService.checkAllergies(
        ['NSAIDs'],
        [{ name: 'Brandprofen', therapeuticClass: 'NSAID' }],
      );
      expect(alerts[0]).toMatchObject({ matchType: 'class', drugClass: 'nsaids' });
    });

    it('does not match on substrings of unrelated drug names', () => {
      // "penicillamine" is not a penicillin
      expect(
        safetyAlertService.checkAllergies(['penicillin'], [{ name: 'Penicillamine' }]),
      ).toEqual([]);
    });

    it('raises nothing for unrelated drugs, NKDA, or blank input', () => {
      expect(safetyAlertService.checkAllergies(['penicillin'], [{ name: 'Metformin' }])).toEqual(
        [],
      );
      expect(safetyAlertService.checkAllergies([], [{ name: 'Amoxicillin' }])).toEqual([]);
      expect(safetyAlertService.checkAllergies(['  '], [{ name: 'Amoxicillin' }])).toEqual([]);
      expect(safetyAlertService.checkAllergies(['penicillin'], [{ name: '' }])).toEqual([]);
    });
  });

  describe('DrugInteractionService.checkDuplicateTherapy', () => {
    it('flags two drugs from the same therapeutic class', () => {
      const findings = drugInteractionService.checkDuplicateTherapy([
        { name: 'Lisinopril 10mg' },
        { name: 'Enalapril 5mg' },
        { name: 'Metformin' },
      ]);

      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        type: 'DUPLICATE_THERAPY',
        therapeuticClass: 'ace-inhibitors',
        medications: ['Lisinopril 10mg', 'Enalapril 5mg'],
      });
    });

    it('does not flag the same drug listed twice', () => {
      expect(
        drugInteractionService.checkDuplicateTherapy([
          { name: 'Atorvastatin' },
          { name: 'atorvastatin' },
        ]),
      ).toEqual([]);
    });

    it('uses declared classes and reports each overlapping class', () => {
      const findings = drugInteractionService.checkDuplicateTherapy([
        { name: 'Sertraline' },
        { name: 'NewSSRI', therapeuticClasses: ['SSRI'] },
        { name: 'Omeprazole' },
        { name: 'Pantoprazole' },
      ]);

      expect(findings.map((f) => f.therapeuticClass).sort()).toEqual([
        'proton-pump-inhibitors',
        'ssris',
      ]);
    });

    it('returns nothing for an empty or unrelated list', () => {
      expect(drugInteractionService.checkDuplicateTherapy([])).toEqual([]);
      expect(
        drugInteractionService.checkDuplicateTherapy([
          { name: 'Metformin' },
          { name: 'Lisinopril' },
        ]),
      ).toEqual([]);
    });
  });

  describe('SafetyAlertService.generateAlertsForPrescription', () => {
    it('raises allergy and duplicate-therapy alerts from the catalogue drugs', async () => {
      const alertRepository = {
        create: jest.fn((a) => a),
        save: jest.fn(async (a) => a),
      };
      const drugRepository = {
        find: jest.fn(async () => [
          { id: 'd1', name: 'Amoxil', genericName: 'Amoxicillin' },
          { id: 'd2', name: 'Prinivil', genericName: 'Lisinopril' },
          { id: 'd3', name: 'Vasotec', genericName: 'Enalapril' },
        ]),
      };
      const interactions = {
        checkInteractions: jest.fn(async () => ({
          hasInteractions: false,
          warnings: [],
          highestSeverity: 'none',
        })),
        checkDuplicateTherapy:
          drugInteractionService.checkDuplicateTherapy.bind(drugInteractionService),
      };
      const service = new SafetyAlertService(
        alertRepository as any,
        drugRepository as any,
        interactions as any,
      );

      const alerts = await service.generateAlertsForPrescription({
        id: 'rx-1',
        patientAllergies: ['penicillin'],
        items: [{ drugId: 'd1' }, { drugId: 'd2' }, { drugId: 'd3' }],
      } as unknown as Prescription);

      expect(alerts.map((a) => [a.alertType, a.severity])).toEqual([
        ['allergy', 'critical'],
        ['duplicate-therapy', 'moderate'],
      ]);
    });
  });
});
