// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[object.type='MemberExpression'][object.object.name=/^(req|request)$/][object.property.name='user'][property.name='id']",
          message: 'JwtAuthGuard exposes the authenticated actor as userId, not id.',
        },
      ],
      "prettier/prettier": ["error", { endOfLine: "auto" }],
    },
  },
  {
    files: ['**/*.service.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "ThrowStatement > NewExpression[callee.name='Error']",
          message:
            'Do not throw plain Error in services. Use NotFoundException (or an AppErrorCode-based exception) so the GlobalExceptionFilter maps it to the correct HTTP status.',
        },
      ],
    },
  },
  {
    files: ['**/*.controller.ts'],
    plugins: {
      local: {
        rules: {
          'body-dto-validated': {
            meta: {
              type: 'problem',
              docs: {
                description:
                  'Controller @Body() parameter types must be classes decorated with class-validator decorators.',
              },
              schema: [],
            },
            create(context) {
              const parserServices = context.sourceCode.parserServices;
              if (!parserServices?.program || !parserServices.esTreeNodeToTSNodeMap) {
                return {};
              }
              const checker = parserServices.program.getTypeChecker();
              const VALIDATOR_DECORATORS = new Set([
                'IsString',
                'IsNumber',
                'IsInt',
                'IsBoolean',
                'IsArray',
                'IsObject',
                'IsEnum',
                'IsDate',
                'IsUUID',
                'IsEmail',
                'IsUrl',
                'IsOptional',
                'IsNotEmpty',
                'IsDefined',
                'IsIn',
                'IsPositive',
                'IsNegative',
                'IsDecimal',
                'IsPhoneNumber',
                'IsPostalCode',
                'IsJSON',
                'IsNotEmptyObject',
                'IsInstance',
                'IsMongoId',
                'IsNumberString',
                'IsBooleanString',
                'IsDateString',
                'IsMilitaryTime',
                'IsTimeZone',
                'IsLatitude',
                'IsLongitude',
                'IsFQDN',
                'IsIP',
                'IsMACAddress',
                'IsPort',
                'IsCurrency',
                'IsCreditCard',
                'IsHexColor',
                'IsRgbColor',
                'IsHSL',
                'IsSemVer',
                'IsISBN',
                'IsISSN',
                'IsISIN',
                'IsBIC',
                'IsIBAN',
                'IsEAN',
                'IsIdentityCard',
                'IsPassportNumber',
                'IsTaxId',
                'IsLocale',
                'IsAlpha',
                'IsAlphanumeric',
                'IsAscii',
                'IsBase32',
                'IsBase58',
                'IsBase64',
                'IsByteLength',
                'IsHash',
                'IsJWT',
                'IsLowercase',
                'IsUppercase',
                'IsVariableWidth',
                'IsSurrogatePair',
                'IsMultibyte',
                'IsFullWidth',
                'IsHalfWidth',
                'IsStrongPassword',
                'IsNotEmpty',
                'IsNotEmptyObject',
                'IsNotEmpty',
                'IsEnum',
                'IsArray',
                'ArrayMinSize',
                'ArrayMaxSize',
                'ArrayUnique',
                'ArrayNotEmpty',
                'ArrayContains',
                'ArrayNotContains',
                'Min',
                'Max',
                'MinLength',
                'MaxLength',
                'Length',
                'MinDate',
                'MaxDate',
                'Matches',
                'NotEquals',
                'Equals',
                'ValidateNested',
                'Validate',
                'ValidateIf',
                'ValidateBy',
                'ValidatePromise',
                'Allow',
                'IsNotEmpty',
                'IsOptional',
                'IsDefined',
                'IsNotEmptyObject',
                'IsInstance',
                'IsIn',
                'IsNotIn',
                'IsEmpty',
                'IsNotEmpty',
                'IsBoolean',
                'IsString',
                'IsNumber',
                'IsInt',
                'IsEnum',
                'IsArray',
                'IsObject',
                'IsDate',
                'IsUUID',
                'IsEmail',
                'IsUrl',
                'IsOptional',
                'IsNotEmpty',
                'IsDefined',
                'IsIn',
                'IsPositive',
                'IsNegative',
                'IsDecimal',
                'IsPhoneNumber',
                'IsPostalCode',
                'IsJSON',
                'IsNotEmptyObject',
                'IsInstance',
                'IsMongoId',
                'IsNumberString',
                'IsBooleanString',
                'IsDateString',
                'IsMilitaryTime',
                'IsTimeZone',
                'IsLatitude',
                'IsLongitude',
                'IsFQDN',
                'IsIP',
                'IsMACAddress',
                'IsPort',
                'IsCurrency',
                'IsCreditCard',
                'IsHexColor',
                'IsRgbColor',
                'IsHSL',
                'IsSemVer',
                'IsISBN',
                'IsISSN',
                'IsISIN',
                'IsBIC',
                'IsIBAN',
                'IsEAN',
                'IsIdentityCard',
                'IsPassportNumber',
                'IsTaxId',
                'IsLocale',
                'IsAlpha',
                'IsAlphanumeric',
                'IsAscii',
                'IsBase32',
                'IsBase58',
                'IsBase64',
                'IsByteLength',
                'IsHash',
                'IsJWT',
                'IsLowercase',
                'IsUppercase',
                'IsVariableWidth',
                'IsSurrogatePair',
                'IsMultibyte',
                'IsFullWidth',
                'IsHalfWidth',
                'IsStrongPassword',
                'IsNotEmpty',
                'IsNotEmptyObject',
                'IsEnum',
                'IsArray',
                'ArrayMinSize',
                'ArrayMaxSize',
                'ArrayUnique',
                'ArrayNotEmpty',
                'ArrayContains',
                'ArrayNotContains',
                'Min',
                'Max',
                'MinLength',
                'MaxLength',
                'Length',
                'MinDate',
                'MaxDate',
                'Matches',
                'NotEquals',
                'Equals',
                'ValidateNested',
                'Validate',
                'ValidateIf',
                'ValidateBy',
                'ValidatePromise',
                'Allow',
              ]);

              function isBodyDecorator(decorator) {
                const expr = decorator.expression;
                if (expr.type === 'CallExpression') {
                  const callee = expr.callee;
                  if (callee.type === 'Identifier') return callee.name === 'Body';
                  if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') {
                    return callee.property.name === 'Body';
                  }
                }
                if (expr.type === 'Identifier') return expr.name === 'Body';
                return false;
              }

              function hasValidatorDecorator(symbol) {
                const declarations = symbol.getDeclarations() ?? [];
                for (const decl of declarations) {
                  const tsDecl = decl;
                  const modifiers = tsDecl.modifiers;
                  if (!modifiers) continue;
                  for (const mod of modifiers) {
                    if (mod.kind !== 171 /* ts.SyntaxKind.Decorator */) continue;
                    const expr = mod.expression;
                    let name;
                    if (expr.kind === 210 /* CallExpression */) {
                      const callee = expr.expression;
                      if (callee.kind === 80 /* Identifier */) name = callee.text;
                      else if (callee.kind === 208 /* PropertyAccessExpression */) name = callee.name.text;
                    } else if (expr.kind === 80 /* Identifier */) {
                      name = expr.text;
                    }
                    if (name && VALIDATOR_DECORATORS.has(name)) return true;
                  }
                }
                return false;
              }

              return {
                MethodDefinition(node) {
                  const value = node.value;
                  if (!value || value.type !== 'FunctionExpression') return;
                  for (const param of value.params) {
                    if (param.type !== 'TSParameterProperty' && param.type !== 'Identifier') continue;
                    const decorators = param.decorators ?? [];
                    if (!decorators.some(isBodyDecorator)) continue;
                    const tsParam = parserServices.esTreeNodeToTSNodeMap.get(param);
                    const tsType = checker.getTypeAtLocation(tsParam);
                    const symbol = tsType.getSymbol();
                    if (!symbol) continue;
                    const name = symbol.getName();
                    if (name === 'Object' || name === 'any' || name === 'unknown') {
                      context.report({
                        node: param,
                        message:
                          '@Body() parameter has no concrete DTO type. Use a class decorated with class-validator decorators.',
                      });
                      continue;
                    }
                    const declarations = symbol.getDeclarations() ?? [];
                    const isInterface = declarations.some(
                      (d) => d.kind === 262 /* ts.SyntaxKind.InterfaceDeclaration */,
                    );
                    if (isInterface) {
                      context.report({
                        node: param,
                        message: `@Body() type "${name}" is a TypeScript interface. Convert it to a class with class-validator decorators.`,
                      });
                      continue;
                    }
                    const isClass = declarations.some(
                      (d) => d.kind === 260 /* ts.SyntaxKind.ClassDeclaration */,
                    );
                    if (!isClass) continue;
                    if (!hasValidatorDecorator(symbol)) {
                      context.report({
                        node: param,
                        message: `@Body() DTO "${name}" has no class-validator decorators. Add validators so whitelist validation accepts its fields.`,
                      });
                    }
                  }
                },
              };
            },
          },
        },
      },
    },
    rules: {
      'local/body-dto-validated': 'error',
    },
  },
);