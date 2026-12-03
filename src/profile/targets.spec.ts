import { bmr, computeTargets, deficitShare, type TargetInput } from './targets';

const male: TargetInput = {
  sex: 'male',
  age: 30,
  heightCm: 175,
  weightKg: 80,
  activityLevel: 'moderate',
  goal: 'lose',
};

describe('targets', () => {
  it('computes Mifflin-St Jeor BMR', () => {
    // 10*80 + 6.25*175 - 5*30 + 5 = 1748.75
    expect(bmr({ sex: 'male', age: 30, heightCm: 175, weightKg: 80 })).toBeCloseTo(1748.75);
    // 10*60 + 6.25*160 - 5*30 - 161 = 1289
    expect(bmr({ sex: 'female', age: 30, heightCm: 160, weightKg: 60 })).toBe(1289);
  });

  it('eases the deficit as body fat falls (female thresholds 8 points higher)', () => {
    expect(deficitShare('lose', 'male', 32)).toBe(0.25);
    expect(deficitShare('lose', 'male', 21)).toBe(0.175);
    expect(deficitShare('lose', 'male', 10)).toBe(0.1);
    expect(deficitShare('lose', 'female', 29)).toBe(0.175);
    expect(deficitShare('lose', 'male', null)).toBe(0.2);
    expect(deficitShare('recomp', 'male', 35)).toBe(0.2);
    expect(deficitShare('maintain', 'male', 35)).toBe(0);
  });

  it('uses the body-fat deficit, protein from lean mass, fat 25%', () => {
    const t = computeTargets({ ...male, bodyFatPct: 30 });
    expect(t.tdee).toBe(2711);
    expect(t.calories).toBe(Math.round((2710.5625 * 0.75) / 10) * 10); // 2030
    expect(t.proteinG).toBe(Math.round(80 * 0.7 * 2.2)); // 123
    expect(t.fatG).toBe(Math.round((t.calories * 0.25) / 9));
  });

  it('lowers calories as weight drops', () => {
    const before = computeTargets({ ...male, weightKg: 90, bodyFatPct: 30 });
    const after = computeTargets({ ...male, weightKg: 85, bodyFatPct: 30 });
    expect(after.calories).toBeLessThan(before.calories);
  });

  it('caps loss at about 1% of body weight per week', () => {
    const t = computeTargets({ ...male, weightKg: 60, activityLevel: 'very_active', bodyFatPct: 35 });
    const tdee = bmr({ ...male, weightKg: 60 }) * 1.9;
    expect(tdee - t.calories).toBeLessThanOrEqual((60 * 0.01 * 7700) / 7 + 5);
  });

  it('applies the calibration correction to TDEE', () => {
    expect(computeTargets({ ...male, tdeeAdjust: -200 }).tdee).toBe(2511);
  });

  it('never goes below the safety floor', () => {
    const t = computeTargets({
      sex: 'female',
      age: 60,
      heightCm: 150,
      weightKg: 45,
      activityLevel: 'sedentary',
      goal: 'lose',
    });
    expect(t.calories).toBe(1200);
  });
});
