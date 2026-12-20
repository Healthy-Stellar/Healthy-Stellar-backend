/**
 * Therapeutic-class reference data used by medication safety screening
 * (allergy cross-sensitivity and duplicate-therapy detection).
 *
 * The drug catalogue (`Drug` entity) carries no class information, and
 * reconciliation medication lists are free-form JSON, so class membership is
 * resolved here from generic drug names. A medication may also declare its own
 * class via `therapeuticClass` / `therapeuticClasses` / `drugClass`, which is
 * honoured in addition to this table.
 */

/** Minimal medication shape accepted by the screening helpers. */
export interface ScreenableMedication {
  name: string;
  genericName?: string;
  brandName?: string;
  drugId?: string;
  therapeuticClass?: string;
  therapeuticClasses?: string[];
  drugClass?: string;
}

interface DrugClassDefinition {
  /** Canonical class key. */
  key: string;
  /** Human-readable label used in alert text. */
  label: string;
  /** Other names clinicians use for the class (e.g. in allergy lists). */
  aliases: string[];
  /** Generic drug names belonging to the class (lower case). */
  members: string[];
}

const DRUG_CLASSES: DrugClassDefinition[] = [
  {
    key: 'penicillins',
    label: 'Penicillins',
    aliases: ['penicillin', 'pcn', 'beta-lactam penicillin', 'aminopenicillin'],
    members: [
      'penicillin',
      'penicillin g',
      'penicillin v',
      'amoxicillin',
      'ampicillin',
      'piperacillin',
      'nafcillin',
      'oxacillin',
      'dicloxacillin',
      'cloxacillin',
      'flucloxacillin',
      'ticarcillin',
    ],
  },
  {
    key: 'cephalosporins',
    label: 'Cephalosporins',
    aliases: ['cephalosporin'],
    members: [
      'cephalexin',
      'cefazolin',
      'cefadroxil',
      'cefuroxime',
      'cefaclor',
      'cefprozil',
      'cefoxitin',
      'ceftriaxone',
      'cefotaxime',
      'ceftazidime',
      'cefdinir',
      'cefixime',
      'cefpodoxime',
      'cefepime',
      'ceftaroline',
    ],
  },
  {
    key: 'carbapenems',
    label: 'Carbapenems',
    aliases: ['carbapenem'],
    members: ['imipenem', 'meropenem', 'ertapenem', 'doripenem'],
  },
  {
    key: 'sulfonamide-antibiotics',
    label: 'Sulfonamide antibiotics',
    aliases: ['sulfa', 'sulfa drugs', 'sulfonamide', 'sulfonamides'],
    members: ['sulfamethoxazole', 'sulfadiazine', 'sulfisoxazole', 'sulfasalazine'],
  },
  {
    key: 'macrolides',
    label: 'Macrolides',
    aliases: ['macrolide'],
    members: ['azithromycin', 'clarithromycin', 'erythromycin'],
  },
  {
    key: 'fluoroquinolones',
    label: 'Fluoroquinolones',
    aliases: ['fluoroquinolone', 'quinolone', 'quinolones'],
    members: ['ciprofloxacin', 'levofloxacin', 'moxifloxacin', 'ofloxacin'],
  },
  {
    key: 'nsaids',
    label: 'NSAIDs',
    aliases: ['nsaid', 'non-steroidal anti-inflammatory', 'non-steroidal anti-inflammatory drugs'],
    members: [
      'aspirin',
      'ibuprofen',
      'naproxen',
      'diclofenac',
      'ketorolac',
      'indomethacin',
      'meloxicam',
      'celecoxib',
      'etodolac',
      'piroxicam',
      'nabumetone',
    ],
  },
  {
    key: 'opioids',
    label: 'Opioids',
    aliases: ['opioid', 'opiate', 'opiates', 'narcotic', 'narcotics'],
    members: [
      'morphine',
      'codeine',
      'oxycodone',
      'hydrocodone',
      'hydromorphone',
      'fentanyl',
      'tramadol',
      'methadone',
      'tapentadol',
      'meperidine',
      'oxymorphone',
    ],
  },
  {
    key: 'benzodiazepines',
    label: 'Benzodiazepines',
    aliases: ['benzodiazepine', 'benzo', 'benzos'],
    members: [
      'lorazepam',
      'diazepam',
      'alprazolam',
      'clonazepam',
      'midazolam',
      'temazepam',
      'chlordiazepoxide',
    ],
  },
  {
    key: 'ace-inhibitors',
    label: 'ACE inhibitors',
    aliases: ['ace inhibitor', 'ace-i', 'acei'],
    members: [
      'lisinopril',
      'enalapril',
      'ramipril',
      'captopril',
      'benazepril',
      'quinapril',
      'perindopril',
      'fosinopril',
    ],
  },
  {
    key: 'arbs',
    label: 'Angiotensin II receptor blockers',
    aliases: ['arb', 'angiotensin receptor blocker', 'angiotensin receptor blockers'],
    members: ['losartan', 'valsartan', 'irbesartan', 'candesartan', 'olmesartan', 'telmisartan'],
  },
  {
    key: 'beta-blockers',
    label: 'Beta blockers',
    aliases: ['beta blocker', 'beta-blocker'],
    members: [
      'metoprolol',
      'atenolol',
      'carvedilol',
      'propranolol',
      'bisoprolol',
      'labetalol',
      'nadolol',
      'nebivolol',
    ],
  },
  {
    key: 'statins',
    label: 'HMG-CoA reductase inhibitors (statins)',
    aliases: ['statin', 'hmg-coa reductase inhibitor'],
    members: [
      'atorvastatin',
      'simvastatin',
      'rosuvastatin',
      'pravastatin',
      'lovastatin',
      'fluvastatin',
      'pitavastatin',
    ],
  },
  {
    key: 'ssris',
    label: 'Selective serotonin reuptake inhibitors',
    aliases: ['ssri'],
    members: [
      'sertraline',
      'fluoxetine',
      'citalopram',
      'escitalopram',
      'paroxetine',
      'fluvoxamine',
    ],
  },
  {
    key: 'proton-pump-inhibitors',
    label: 'Proton pump inhibitors',
    aliases: ['ppi', 'proton pump inhibitor'],
    members: [
      'omeprazole',
      'esomeprazole',
      'pantoprazole',
      'lansoprazole',
      'rabeprazole',
      'dexlansoprazole',
    ],
  },
  {
    key: 'anticoagulants',
    label: 'Anticoagulants',
    aliases: ['anticoagulant', 'blood thinner', 'blood thinners'],
    members: [
      'warfarin',
      'apixaban',
      'rivaroxaban',
      'dabigatran',
      'edoxaban',
      'heparin',
      'enoxaparin',
      'dalteparin',
      'fondaparinux',
    ],
  },
  {
    key: 'sulfonylureas',
    label: 'Sulfonylureas',
    aliases: ['sulfonylurea'],
    members: ['glipizide', 'glyburide', 'glimepiride', 'gliclazide'],
  },
];

/**
 * Clinically recognised cross-sensitivity between classes. A patient allergic
 * to the key class may react to the listed classes, at lower probability than
 * a same-class exposure, so these raise a moderate (not critical) alert.
 */
const CROSS_SENSITIVITY: Record<string, string[]> = {
  penicillins: ['cephalosporins', 'carbapenems'],
  cephalosporins: ['penicillins', 'carbapenems'],
  carbapenems: ['penicillins', 'cephalosporins'],
};

const CLASS_BY_KEY = new Map(DRUG_CLASSES.map((c) => [c.key, c]));

/** Lower-case, trim and collapse whitespace. */
export function normalizeDrugTerm(value: string | undefined | null): string {
  return (value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * True when `term` appears in `text` as a whole word or phrase, so that
 * "amoxicillin 500 mg capsule" and "amoxicillin/clavulanate" both contain
 * "amoxicillin" but "penicillamine" does not contain "penicillin".
 */
function containsTerm(text: string, term: string): boolean {
  if (!text || !term) return false;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(text);
}

/** Resolve a free-text class name (key, label or alias) to a class key. */
function resolveClassName(value: string): string | null {
  const term = normalizeDrugTerm(value);
  if (!term) return null;
  for (const cls of DRUG_CLASSES) {
    if (cls.key === term || normalizeDrugTerm(cls.label) === term || cls.aliases.includes(term)) {
      return cls.key;
    }
  }
  return null;
}

/** All name strings a medication can be identified by. */
export function medicationNames(medication: ScreenableMedication): string[] {
  return [medication.name, medication.genericName, medication.brandName]
    .map(normalizeDrugTerm)
    .filter((n) => n.length > 0);
}

/** Therapeutic class keys a medication belongs to. */
export function classesForMedication(medication: ScreenableMedication): Set<string> {
  const classes = new Set<string>();
  const names = medicationNames(medication);

  for (const cls of DRUG_CLASSES) {
    if (cls.members.some((member) => names.some((name) => containsTerm(name, member)))) {
      classes.add(cls.key);
    }
  }

  const declared = [
    medication.therapeuticClass,
    medication.drugClass,
    ...(Array.isArray(medication.therapeuticClasses) ? medication.therapeuticClasses : []),
  ];
  for (const value of declared) {
    if (typeof value !== 'string') continue;
    const key = resolveClassName(value);
    if (key) classes.add(key);
  }

  return classes;
}

/**
 * Class keys implied by a recorded allergy. "Penicillin" resolves to the
 * penicillin class; an allergy to a specific drug ("amoxicillin") also implies
 * its whole class.
 */
export function classesForAllergen(allergen: string): Set<string> {
  const classes = new Set<string>();
  const term = normalizeDrugTerm(allergen);
  if (!term) return classes;

  const named = resolveClassName(term);
  if (named) classes.add(named);

  for (const cls of DRUG_CLASSES) {
    if (cls.members.some((member) => containsTerm(term, member))) {
      classes.add(cls.key);
    }
  }
  return classes;
}

/** Classes with known cross-sensitivity to any of the given classes. */
export function crossSensitiveClasses(classKeys: Iterable<string>): Set<string> {
  const result = new Set<string>();
  for (const key of classKeys) {
    for (const related of CROSS_SENSITIVITY[key] ?? []) {
      result.add(related);
    }
  }
  return result;
}

export function classLabel(classKey: string): string {
  return CLASS_BY_KEY.get(classKey)?.label ?? classKey;
}

/** Whether the medication's name(s) contain the allergen as a whole word. */
export function medicationMatchesAllergenName(
  medication: ScreenableMedication,
  allergen: string,
): boolean {
  const term = normalizeDrugTerm(allergen);
  return medicationNames(medication).some((name) => containsTerm(name, term));
}
