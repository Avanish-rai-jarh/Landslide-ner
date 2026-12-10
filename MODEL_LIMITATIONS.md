# Model Limitations and Evaluation

## 1. Model overview

LandslideGuard uses a Random Forest classifier to estimate landslide likelihood from terrain, soil, and rainfall-related features. The deployed Flask application loads `models/landslide_model_dynamic.pkl` and uses these ten input features:

- Elevation
- Slope
- Aspect
- Annual rainfall
- Soil clay
- Soil sand
- Soil pH
- Rainfall over the previous 24 hours
- Rainfall over the previous 3 days
- Rainfall over the previous 7 days

The application currently uses a probability threshold of 0.50. This is a software classification threshold, not a calibrated or officially approved operational warning threshold.

## 2. Reported evaluation

The notebook's dynamic-model training section reports a stratified, random 80/20 train-test split using `random_state=42`. The reported test-set metrics are:

| Metric | Reported result |
|---|---:|
| Accuracy | 77.52% |
| Precision | 82.31% |
| Recall | 75.35% |
| F1-score | 78.68% |

The reported confusion matrix is:

| | Predicted 0 | Predicted 1 |
|---|---:|---:|
| Actual 0 | 93 | 23 |
| Actual 1 | 35 | 107 |

This corresponds to 200 correct predictions out of 258 test records.

These figures are the results reported by the notebook for its dynamic model. They should not be interpreted as a guarantee of performance on new locations, future events, or live operational conditions. Other notebook sections evaluate a separate, older model configuration; their metrics are not the metrics listed above.

## 3. Dataset observations

The dynamic dataset file contains 1,288 rows, with 707 positive and 581 negative labels. An audit found 1,216 unique coordinate pairs and 72 additional rows at coordinates that already occur elsewhere. The repeated-coordinate groups contain repeated positive records.

Repeated observations can give some locations disproportionate influence and may make a random row-based evaluation optimistic if related records occur in both the training and test sets. The notebook's random split does not establish that the test set is geographically independent. The audit identifies this as a risk; it does not by itself establish how many repeated records crossed the actual split.

The recorded event dates range from 1956-01-01 to 2023-08-16. Dataset coverage, source consistency, label quality, and how well the records represent current conditions all affect model reliability.

## 4. Important limitations

- **Geographic generalization:** A random train-test split is not a substitute for testing on entirely separate geographic areas. Performance may vary across districts, states, terrain types, and locations not represented in training.
- **Temporal generalization:** The reported evaluation does not demonstrate performance on a later, held-out time period or on future landslide events.
- **Class and location representation:** Repeated records and uneven geographic coverage can bias what the model learns and how evaluation metrics appear.
- **Input quality:** Predictions depend on the accuracy, availability, units, and freshness of terrain, soil, and rainfall inputs. Missing, stale, estimated, or mismatched inputs can reduce reliability.
- **Probability calibration:** The reported metrics do not establish that a predicted probability corresponds to the real-world frequency of landslides. The 0.50 threshold has not been established as an operational warning threshold.
- **Changing conditions:** Local drainage, land-use changes, construction, vegetation, geological conditions, and extreme weather may not be fully represented by the model inputs.
- **Not an official warning service:** The model has not been demonstrated here to meet the validation, monitoring, or approval requirements of an official landslide early-warning system.

## 5. Recommended interpretation and use

Treat the output as an experimental decision-support estimate, not a definitive statement that a landslide will or will not occur. Do not use it as the sole basis for evacuation, route selection, construction, or other safety-critical decisions. Follow local authorities and official weather and disaster-management advisories.

## 6. Recommended future validation

Before relying on the model for operational decisions, the project should:

1. Deduplicate or otherwise account for repeated observations and document the data-cleaning rules.
2. Evaluate with geographic holdouts so that test locations are not represented in training.
3. Perform temporal validation using later events or a later time period held out from training.
4. Test on independently collected, verified landslide and non-landslide observations.
5. Assess probability calibration and choose any decision threshold using an explicit cost and safety analysis.
6. Report metrics by region, time period, and relevant data-quality conditions.
7. Monitor performance and data drift as new observations become available.

## 7. Reproducibility reference

The model configuration and reported dynamic-model evaluation are documented in `notebooks/global_landslide_model.ipynb`. The deployed artifact referenced by the application is `models/landslide_model_dynamic.pkl`.

The reported scores should be updated whenever the training data, preprocessing, model configuration, or evaluation procedure changes.
