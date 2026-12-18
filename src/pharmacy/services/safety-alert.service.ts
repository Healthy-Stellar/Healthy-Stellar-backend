import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { SafetyAlert } from '../entities/safety-alert.entity';
import { Prescription } from '../entities/prescription.entity';
import { Drug } from '../entities/drug.entity';
import { DrugInteractionService } from './drug-interaction.service';
import {
  ScreenableMedication,
  classesForAllergen,
  classesForMedication,
  classLabel,
  crossSensitiveClasses,
  medicationMatchesAllergenName,
} from '../clinical/drug-classes';

export interface AllergyAlert {
  type: 'ALLERGY';
  /** critical: same drug or same class; moderate: known cross-sensitivity. */
  severity: 'critical' | 'moderate';
  matchType: 'direct' | 'class' | 'cross-sensitivity';
  allergen: string;
  medication: string;
  drugClass?: string;
  description: string;
  recommendation: string;
}

@Injectable()
export class SafetyAlertService {
  constructor(
    @InjectRepository(SafetyAlert)
    private alertRepository: Repository<SafetyAlert>,
    @InjectRepository(Drug)
    private drugRepository: Repository<Drug>,
    private drugInteractionService: DrugInteractionService,
  ) {}

  /**
   * Screen medications against a patient's documented allergies.
   *
   * Raises at most one alert per (allergen, medication) pair, at the most
   * severe match found:
   *  - direct: the medication is the allergen ("amoxicillin" vs "Amoxicillin 500 mg")
   *  - class: same therapeutic class ("penicillin" allergy vs amoxicillin)
   *  - cross-sensitivity: related class ("penicillin" allergy vs cephalexin)
   */
  checkAllergies(patientAllergies: string[], medications: ScreenableMedication[]): AllergyAlert[] {
    const allergens = (patientAllergies ?? [])
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim())
      .filter((a) => a.length > 0);
    const alerts: AllergyAlert[] = [];

    for (const allergen of allergens) {
      const allergenClasses = classesForAllergen(allergen);
      const relatedClasses = crossSensitiveClasses(allergenClasses);

      for (const medication of medications ?? []) {
        if (!medication || typeof medication.name !== 'string' || !medication.name.trim()) continue;

        const medicationClasses = classesForMedication(medication);
        const sharedClass = [...allergenClasses].find((c) => medicationClasses.has(c));
        const relatedClass = [...relatedClasses].find(
          (c) => medicationClasses.has(c) && !allergenClasses.has(c),
        );

        if (medicationMatchesAllergenName(medication, allergen)) {
          alerts.push({
            type: 'ALLERGY',
            severity: 'critical',
            matchType: 'direct',
            allergen,
            medication: medication.name,
            description: `Patient has a documented allergy to ${allergen}; ${medication.name} contains it`,
            recommendation: 'Do not administer. Contact prescriber immediately.',
          });
        } else if (sharedClass) {
          alerts.push({
            type: 'ALLERGY',
            severity: 'critical',
            matchType: 'class',
            allergen,
            medication: medication.name,
            drugClass: sharedClass,
            description: `Patient has a documented allergy to ${allergen}; ${medication.name} belongs to the same class (${classLabel(sharedClass)})`,
            recommendation: 'Do not administer. Contact prescriber for an alternative agent.',
          });
        } else if (relatedClass) {
          alerts.push({
            type: 'ALLERGY',
            severity: 'moderate',
            matchType: 'cross-sensitivity',
            allergen,
            medication: medication.name,
            drugClass: relatedClass,
            description: `Patient has a documented allergy to ${allergen}; ${medication.name} (${classLabel(relatedClass)}) has known cross-sensitivity`,
            recommendation:
              'Verify the nature of the reaction with the patient and prescriber before administering.',
          });
        }
      }
    }

    return alerts;
  }

  async generateAlertsForPrescription(prescription: Prescription): Promise<SafetyAlert[]> {
    const alerts: SafetyAlert[] = [];

    // Check drug interactions
    const drugIds = prescription.items.map((item) => item.drugId);
    const interactionCheck = await this.drugInteractionService.checkInteractions(drugIds);

    if (interactionCheck.hasInteractions) {
      for (const warning of interactionCheck.warnings) {
        const alert = this.alertRepository.create({
          prescriptionId: prescription.id,
          alertType: 'drug-interaction',
          severity: warning.severity === 'contraindicated' ? 'critical' : (warning.severity as any),
          message: `Interaction detected between ${warning.drug1Name} and ${warning.drug2Name}`,
          recommendation: warning.management,
        });
        alerts.push(alert);
      }
    }

    const drugs = drugIds.length
      ? await this.drugRepository.find({ where: { id: In(drugIds) } })
      : [];
    const medications: ScreenableMedication[] = drugs.map((drug) => ({
      name: drug.name,
      genericName: drug.genericName,
      drugId: drug.id,
    }));

    // Check allergies (including same-class and cross-sensitivity matches)
    if (prescription.patientAllergies && prescription.patientAllergies.length > 0) {
      for (const allergy of this.checkAllergies(prescription.patientAllergies, medications)) {
        alerts.push(
          this.alertRepository.create({
            prescriptionId: prescription.id,
            alertType: 'allergy',
            severity: allergy.severity,
            message: allergy.description,
            recommendation: allergy.recommendation,
          }),
        );
      }
    }

    // Check for duplicate therapy (same therapeutic class)
    for (const duplicate of this.drugInteractionService.checkDuplicateTherapy(medications)) {
      alerts.push(
        this.alertRepository.create({
          prescriptionId: prescription.id,
          alertType: 'duplicate-therapy',
          severity: duplicate.severity,
          message: duplicate.description,
          recommendation: duplicate.recommendation,
        }),
      );
    }

    // Save all alerts
    if (alerts.length > 0) {
      return await this.alertRepository.save(alerts);
    }

    return [];
  }

  async getAlertsByPrescription(prescriptionId: string): Promise<SafetyAlert[]> {
    return await this.alertRepository.find({
      where: { prescriptionId },
      order: { severity: 'DESC', createdAt: 'DESC' },
    });
  }

  async acknowledgeAlert(
    alertId: string,
    pharmacistId: string,
    notes?: string,
  ): Promise<SafetyAlert> {
    const alert = await this.alertRepository.findOne({ where: { id: alertId } });

    alert.acknowledged = true;
    alert.acknowledgedBy = pharmacistId;
    alert.acknowledgedAt = new Date();
    if (notes) {
      alert.pharmacistNotes = notes;
    }

    return await this.alertRepository.save(alert);
  }
}
